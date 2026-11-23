// Reads a tileset from a .3tz, the OGC 3D Tiles archive: an uncompressed ZIP with tileset.json and the tiles it names at its root.
//
// 3d-tiles-renderer 0.5 cannot open one. This file is the missing part: a plugin that answers the library's requests
// for <archive>/<path> from the archive.
// Only the pieces asked for are read, by range requests from a host (or slices of a dropped File).
// First the end of the file is read, for the ZIP's central directory. Then each tile is read where the directory
// says it is. Whether there are ten tiles or ten thousand, nothing else is downloaded.
//
// The archive's own @3dtilesIndex1@ is not used. It maps the MD5 of each path to its offset, for readers that look up
// one file without reading a directory. The central directory already has the offset and the size of every file,
// which is all this reader needs, and every ZIP has one.
// A file in the archive is stored, never deflated, because the tiles are Draco already.

var ZIP_END_SIG = 0x06054b50, ZIP_ENTRY_SIG = 0x02014b50, ZIP_LOCAL_SIG = 0x04034b50;
// Read from the end of the archive at first: the end-of-directory record, and with luck the directory with it.
var ZIP_TAIL_BYTES = 65536;

/** What reads bytes of one archive: ``size`` and ``read(start, end)`` (end exclusive, an ArrayBuffer), from a URL by range requests. */
function archiveFromUrl(url) {
  var whole = null;
  function ranged(range) {
    return fetch(url, { headers: { Range: range } }).then(function(response) {
      if (response.status === 206) {
        var total = /\/(\d+)\s*$/.exec(response.headers.get('Content-Range') || '');
        return response.arrayBuffer().then(function(buffer) { return { buffer: buffer, size: total ? Number(total[1]) : null }; });
      }
      // A host that ignores Range sends the file whole: read it once and answer every later request from it.
      if (!response.ok) throw new Error(url + ': HTTP ' + response.status);
      return response.arrayBuffer().then(function(buffer) { whole = buffer; return { buffer: buffer, size: buffer.byteLength, whole: true }; });
    });
  }
  return {
    tail: function(bytes) {
      return ranged('bytes=-' + bytes).then(function(got) {
        var size = got.size === null ? got.buffer.byteLength : got.size;
        return { size: size, buffer: got.whole ? got.buffer.slice(Math.max(0, size - bytes)) : got.buffer };
      });
    },
    read: function(start, end) {
      if (whole) return Promise.resolve(whole.slice(start, end));
      return ranged('bytes=' + start + '-' + (end - 1)).then(function(got) { return got.whole ? got.buffer.slice(start, end) : got.buffer; });
    }
  };
}

/** The same for a dropped File. */
function archiveFromFile(file) {
  return {
    tail: function(bytes) {
      var start = Math.max(0, file.size - bytes);
      return file.slice(start).arrayBuffer().then(function(buffer) { return { size: file.size, buffer: buffer }; });
    },
    read: function(start, end) { return file.slice(start, end).arrayBuffer(); }
  };
}

/** The central directory of the archive in ``source``: a Map of each file's path to { offset (of its local header), size }. */
function archiveDirectory(source) {
  return source.tail(ZIP_TAIL_BYTES).then(function(tail) {
    var view = new DataView(tail.buffer), at = -1;
    for (var i = view.byteLength - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === ZIP_END_SIG) { at = i; break; }
    }
    if (at < 0) throw new Error('not a ZIP archive: no end-of-directory record');
    var count = view.getUint16(at + 10, true), size = view.getUint32(at + 12, true), offset = view.getUint32(at + 16, true);
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new Error('ZIP64 archives are not read here');
    var first = tail.size - tail.buffer.byteLength;
    var directory = offset >= first ? Promise.resolve(tail.buffer.slice(offset - first, offset - first + size)) : source.read(offset, offset + size);
    return directory.then(function(buffer) {
      var dv = new DataView(buffer), bytes = new Uint8Array(buffer), decoder = new TextDecoder(), files = new Map(), p = 0;
      for (var n = 0; n < count; n++) {
        if (dv.getUint32(p, true) !== ZIP_ENTRY_SIG) throw new Error('the ZIP central directory is damaged');
        if (dv.getUint16(p + 10, true) !== 0) throw new Error('a file in the archive is compressed: tiles are stored as they are');
        var nameLength = dv.getUint16(p + 28, true), extraLength = dv.getUint16(p + 30, true), commentLength = dv.getUint16(p + 32, true);
        files.set(decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength)), { offset: dv.getUint32(p + 42, true), size: dv.getUint32(p + 20, true) });
        p += 46 + nameLength + extraLength + commentLength;
      }
      return files;
    });
  });
}

/** The bytes of one file of the archive, from its local header: ``entry`` is what the directory says of it. One request in the usual
 *  case (no extra field in the local header, as our archives are written); a second when there is one. */
function archiveFile(source, name, entry) {
  var head = 30 + new TextEncoder().encode(name).length;
  return source.read(entry.offset, entry.offset + head + entry.size).then(function(buffer) {
    var view = new DataView(buffer);
    if (buffer.byteLength < 30 || view.getUint32(0, true) !== ZIP_LOCAL_SIG) throw new Error(name + ': no file where the archive says');
    var start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    if (start + entry.size <= buffer.byteLength) return buffer.slice(start, start + entry.size);
    return source.read(entry.offset + start, entry.offset + start + entry.size);
  });
}

/** A function that gives the bytes of a path in the archive (an ArrayBuffer, null if it holds no such path), asking ``source`` for the
 *  central directory once and then for what each path needs. */
function archiveReader(source) {
  var directory = null;
  var read = function(name) {
    if (!directory) directory = archiveDirectory(source);
    return directory.then(function(files) {
      var entry = files.get(name);
      if (entry) read.served.add(name);
      return entry ? archiveFile(source, name, entry) : null;
    });
  };
  read.served = new Set();        // the paths asked for so far
  return read;
}

/** A plugin for the library: a request for ``<prefix><path>`` is answered with that path's file of the archive ``read`` reads;
 *  others are not its. */
function archivePlugin(read, prefix) {
  return { name: 'ORGANELLA_3TZ', fetchData: function(url) {
    if (url.indexOf(prefix) !== 0) return null;
    var name = decodeURIComponent(url.slice(prefix.length).split('?')[0]);
    return Promise.resolve(read(name)).then(function(buffer) {
      return buffer ? new Response(buffer) : new Response(null, { status: 404, statusText: name + ' is not in the archive' });
    });
  } };
}
