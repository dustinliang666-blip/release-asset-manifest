# Release Asset Manifest

Preview the exact files you plan to attach to a GitHub Release. The Action lists workspace-relative paths, byte counts, and lowercase SHA-256 digests in a Markdown table and a JSON document. It streams each file using Node.js 24 built-ins. The Action runs offline and uses only workspace files listed in `files` and the GitHub runner's output channel. Its sample workflow uses read access for checkout.

## Try the workflow

From the repository root, [the example workflow](.github/workflows/example.yml) calls `uses: ./` on three synthetic files and renders the Markdown in the job summary. The workflow runs on manual dispatch. The [Markdown](samples/manifest.md) and [JSON](samples/manifest.json) samples come from a local invocation against the same fixtures.

For a consumer workflow, run this step after building your release files. Use `dustinliang666-blip/release-asset-manifest@v0.1.0` once `v0.1.0` is released.

```yaml
- name: Preview release assets
  uses: dustinliang666-blip/release-asset-manifest@v0.1.0
  id: manifest
  with:
    files: |
      dist/tool linux.zip
      dist/tool windows.zip
```

`files` takes one literal, workspace-relative file path per line. Use `/` on every platform. Spaces inside a path are preserved. Blank lines and whitespace at the ends of lines are ignored. The Action normalizes `./` and repeated separators, removes duplicate normalized paths, then sorts the paths in ascending JavaScript string order. It rejects absolute paths, `..` segments, directories, missing files, and links that resolve outside the workspace. Use finished artifacts you intend to release and keep the workspace stable while hashing.

`markdown_path` and `json_path` point to `manifest.md` and `manifest.json` within a new workspace subdirectory for each run. Use `${{ steps.manifest.outputs.markdown_path }}` or `${{ steps.manifest.outputs.json_path }}` in later steps of the same job. The contents are reproducible for the same paths and bytes. JSON uses `schemaVersion: 1` and an `assets` array of `{ "path", "bytes", "sha256" }` objects.

## Run locally with Node.js 24

From the Action directory in PowerShell, invoke the same entry point that GitHub uses.

```powershell
$env:OMP_NUM_THREADS = '1'
$env:GITHUB_WORKSPACE = (Get-Location).Path
$env:INPUT_FILES = "fixtures/zeta bundle.txt`nfixtures/nested folder/alpha notes.txt`nfixtures/empty.dat"
$env:GITHUB_OUTPUT = (New-TemporaryFile).FullName
node .\index.cjs
Get-Content -LiteralPath $env:GITHUB_OUTPUT
```

`node --test smoke.cjs` verifies the generated files against the samples, sizes and digests against direct reads of the synthetic files, and failure behavior on invalid paths and outside links.

## Browser release review

For hands-on checks of signup, download, or other key browser flows, see the [fixed-scope release review](https://dustinliang666-blip.github.io/glowfen-post/portfolio/release-review/). The example report shows how file digests fit into a wider release check.
