// Files the page fetches itself, such as the worker scripts and decoders of libraries from a CDN. An import map checks the modules it
// names, but not what a library fetches later, so these are read here and kept only if they match the SHA-384 pinned at build time.
var CDN_FILES = /*@files*/{};

/** The bytes of a pinned file; the request fails when what comes back is not the file that was pinned. */
async function pinnedBytes(url) {
  var hash = CDN_FILES[url];
  if (!hash) throw new Error('not pinned: ' + url);
  var reply = await fetch(url, { integrity: hash });
  if (!reply.ok) throw new Error(url + ': ' + reply.status);
  return reply.arrayBuffer();
}

/** An address inside this page for a pinned file, which a library can load as if it were the file's own. */
async function pinnedBlobUrl(url, type) {
  return URL.createObjectURL(new Blob([await pinnedBytes(url)], { type: type }));
}
