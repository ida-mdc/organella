"""Open an image file or a chunked store as a lazy dask array."""
from __future__ import annotations

import logging
import time
from pathlib import Path
from urllib.parse import urlparse

import dask.array as da
import SimpleITK as sitk
import tensorstore as ts
import tifffile

from organella.model.core.chunks import DEFAULT_CHUNK_EDGE

log = logging.getLogger(__name__)

TIFF_SUFFIXES = (".tif", ".tiff")
# Longest first, so ``.nii.gz`` is recognised before ``.gz`` could be.
ITK_SUFFIXES = (".nii.gz", ".nii", ".nrrd", ".nhdr", ".mha", ".mhd", ".mgz")
IMAGE_SUFFIXES = ITK_SUFFIXES + TIFF_SUFFIXES


def image_suffix(path: Path) -> str | None:
    name = path.name.lower()
    return next((s for s in IMAGE_SUFFIXES if name.endswith(s)), None)


def image_stem(path: Path) -> str:
    """The file name without its image suffix: ``a.nii.gz`` is ``a``, not ``a.nii``."""
    suffix = image_suffix(path)
    return path.name[: -len(suffix)] if suffix else path.stem


def image_header(path: Path) -> tuple[tuple[int, ...], str]:
    """Shape and dtype from the file's header, without reading the pixels. A 3D file of one slice is a plane."""
    if image_suffix(path) in TIFF_SUFFIXES:
        with tifffile.TiffFile(path) as tif:
            series = tif.series[0]
            return tuple(int(n) for n in series.shape), str(series.dtype)
    reader = sitk.ImageFileReader()
    reader.SetFileName(str(path))
    reader.ReadImageInformation()
    shape = tuple(int(n) for n in reversed(reader.GetSize()))        # (x, y, z) to (z, y, x)
    return (shape[1:] if len(shape) == 3 and shape[0] == 1 else shape), sitk.GetPixelIDValueAsString(reader.GetPixelID())


def open_image(path: Path) -> da.Array:
    return open_tiff(path) if image_suffix(path) in TIFF_SUFFIXES else open_itk(path)


def open_itk(path: Path) -> da.Array:
    """NIfTI, NRRD or MetaImage, read whole through SimpleITK: none of them can be read in part. A 3D file of one
    slice is a plane, and measuring it as a volume one voxel deep would apply the wrong formulas to every metric."""
    pixels = sitk.GetArrayFromImage(sitk.ReadImage(str(path)))
    return da.from_array(pixels[0] if pixels.ndim == 3 and pixels.shape[0] == 1 else pixels, chunks=DEFAULT_CHUNK_EDGE)

DEFAULT_CACHE_BYTES = 2 << 30


def cache_context(cache_bytes: int = DEFAULT_CACHE_BYTES) -> ts.Context:
    """Decoded chunks kept for reuse, shared by every array opened with it: windows cut from the same stored
    chunk would otherwise each fetch and decode it again. The cap bounds the memory."""
    return ts.Context({"cache_pool": {"total_bytes_limit": cache_bytes}})


def open_tiff(path: Path, chunks: int = DEFAULT_CHUNK_EDGE) -> da.Array:
    """Read lazily by the operating system when the file allows it, else whole: a compressed TIFF cannot be sliced."""
    try:
        pixels = tifffile.memmap(path, mode="r")
    except ValueError:
        pixels = tifffile.imread(path)
    return da.from_array(pixels, chunks=chunks)


def kvstore_spec(url: str) -> dict:
    """Where a store lives. ``s3://`` is read anonymously over HTTPS, which is all a public dataset needs."""
    parsed = urlparse(url)
    if parsed.scheme == "s3":
        key = parsed.path.strip("/")
        return {"driver": "http", "base_url": f"https://{parsed.netloc}.s3.amazonaws.com/{key}/"}
    if parsed.scheme in ("http", "https"):
        return {"driver": "http", "base_url": url.rstrip("/") + "/"}
    return {"driver": "file", "path": str(Path(url).resolve()) + "/"}


def _is_n5(url: str) -> bool:
    return url.rstrip("/").endswith(".n5")


def open_store_array(url: str, array_path: str, context: ts.Context | None = None, window: tuple[slice, ...] | None = None,
                     chunks: int | None = None) -> da.Array:
    """Always in C order (z, y, x): N5 lists dimensions fastest-varying first, and tensorstore passes that order on.

    ``window`` crops it, and ``chunks`` is the edge in voxels of the blocks dask reads, counted from the crop's corner;
    the store's own chunks otherwise. The blocks are read at the edge a run will use, so nothing regroups them afterwards."""
    drivers = ["n5"] if _is_n5(url) else ["zarr3", "zarr"]
    for driver in drivers:
        try:
            # A run measures one snapshot, so a cached chunk is not revalidated with the server on every read.
            spec = {"driver": driver, "kvstore": kvstore_spec(url), "path": array_path, "recheck_cached_data": False}
            store = ts.open(spec, context=context or cache_context()).result()
            break
        except ValueError:
            continue
    else:
        if _is_n5(url):
            raise FileNotFoundError(f"no {' or '.join(drivers)} array '{array_path}' in {url}")
        array = _open_with_zarr(url, array_path)
        array = array[window] if window is not None else array
        return array.rechunk(chunks) if chunks else array
    if _is_n5(url):
        store = store.T
    if window is not None:   # tensorstore does not count a negative start from the end, as a slice does
        resolved = tuple(slice(*w.indices(n)) for w, n in zip(window, store.shape))
        if any(r.stop <= r.start for r in resolved):
            raise ValueError(f"the crop {window} is empty in '{array_path}' of {url}, whose shape is {tuple(store.shape)}")
        store = store[resolved].translate_to[0]
    return da.from_array(_Readable(store), chunks=chunks or tuple(store.chunk_layout.read_chunk.shape), asarray=False)


def _open_with_zarr(url: str, array_path: str) -> da.Array:
    """Arrays that tensorstore's zarr driver refuses are read by zarr-python instead.

    The driver checks array metadata strictly, and some published stores carry members it does not know,
    such as a ``checksum`` on a zstd compressor."""
    import zarr
    from zarr.errors import GroupNotFoundError

    where = kvstore_spec(url)
    if where["driver"] == "http":
        from obstore.store import HTTPStore
        # A body that breaks halfway is not retried by the HTTP client, so reads are retried below; a slow chunk gets time.
        store = zarr.storage.ObjectStore(HTTPStore.from_url(where["base_url"].rstrip("/"), client_options={"timeout": "120s"}), read_only=True)
    else:
        store = zarr.storage.LocalStore(where["path"], read_only=True)
    try:
        array = zarr.open_array(store, path=array_path, mode="r")
    except (FileNotFoundError, GroupNotFoundError, KeyError) as error:
        raise FileNotFoundError(f"no zarr array '{array_path}' in {url}") from error
    return da.from_array(_Retried(array) if where["driver"] == "http" else array, chunks=array.chunks)


class _Retried:
    """An array whose reads are tried again, with growing pauses, when the network drops them.

    A long run reads thousands of chunks from a public bucket, and one that times out halfway through its body ends the
    whole run unless it is asked for again.
    """

    def __init__(self, array, attempts: int = 6, pause: float = 1.0) -> None:
        self._array, self._attempts, self._pause = array, attempts, pause
        self.shape, self.ndim, self.dtype, self.chunks = array.shape, array.ndim, array.dtype, array.chunks

    def __getitem__(self, index):
        from obstore.exceptions import GenericError

        for attempt in range(self._attempts):
            try:
                return self._array[index]
            except (GenericError, OSError, TimeoutError) as error:
                if attempt == self._attempts - 1:
                    raise
                log.warning("a read from the store failed (%s); trying again in %.0f s", str(error)[:120], self._pause * 2 ** attempt)
                time.sleep(self._pause * 2 ** attempt)


class _Readable:
    """What dask needs of an array: a shape, a dtype and slicing that returns numpy."""

    def __init__(self, store: ts.TensorStore) -> None:
        self._store = store
        self.shape, self.ndim, self.dtype = tuple(store.shape), store.ndim, store.dtype.numpy_dtype

    def __getitem__(self, index):
        return self._store[index].read().result()
