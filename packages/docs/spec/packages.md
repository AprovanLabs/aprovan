# Package transfer

Part of the [Aprovan Docs specification](README.md). [Types and packages](types.md) describes the manifest.

A package travels as an ordinary zip file. Its files sit in one top folder or at the root of the archive. An archive without `docpack.yaml` gets one named after that folder.

## Import

Importers treat archives as untrusted and refuse the whole archive when it:

- unpacks to more than 64 MB or holds more than 1,000 files;
- has an absolute path, a `..` segment, a backslash, or control characters in a path;
- has a symbolic link, a special file, or an encrypted entry;
- lists one path twice, ignoring case, or uses a path as both a file and a folder;
- holds `.ts` program code or Markdown whose frontmatter has an `agent` key.

Files the host can't store are skipped and listed. Every document, typed file, and manifest gets a fresh `id`, and references by id inside the package follow. Hosts should write all files at once. `.tsx` and `.html` files should stay inert until a person approves the package.

## Export

Export writes the folder's files under one top folder. References that lead outside the package are listed and left as written.

[Fixtures](fixtures/packages/) pair archives with what import makes of them.
