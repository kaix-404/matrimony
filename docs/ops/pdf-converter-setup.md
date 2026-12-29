# PDF converter setup

`npm run docs:pdf` and `npm run report:build` print markdown through one
renderer (`scripts/lib/markdown-doc.mjs`). The renderer asks pandoc first and
falls back to a Chromium browser. This page is the setup that makes pandoc the
converter those commands pick, on a machine that has never printed a document.

Do it once per machine. It needs no administrator rights, `sudo` or package
manager service.

## Why pandoc with tectonic

| Converter           | Prints the same heading/font everywhere | Notes                              |
| ------------------- | --------------------------------------- | ---------------------------------- |
| pandoc + tectonic   | yes                                     | one small download, no TeX install |
| Browser (Edge/Fast) | yes, but the page box differs per build | works out of the box on Windows    |
| wkhtmltopdf         | older engine, tables differ             | accepted, not the default          |

pandoc alone cannot print: it hands the document to a LaTeX engine, and its own
default engine name is `pdflatex`, which most Windows machines do not have. The
probe in the renderer skips pandoc when no engine answers, so a pandoc without an
engine does not fail a build — it only means the browser keeps printing.

tectonic is the engine chosen here because it is a single portable program. It
downloads the TeX parts it needs on the first print and keeps them in its cache,
so nothing has to be installed or updated by hand.

## Windows: the steps

### 1. Install pandoc

```bash
winget install --id JohnMacFarlane.Pandoc
```

This puts `pandoc.exe` in `%LOCALAPPDATA%\Pandoc` and adds that folder to the
**user** PATH. `pandoc --version` in a new shell prints `pandoc 3.x`.

### 2. Install tectonic

Download the Windows x86_64 zip from
`https://github.com/tectonic-typesetting/tectonic/releases`, unzip it, and move
`tectonic.exe` into `%LOCALAPPDATA%\tectonic\`. There is no installer; the one
file is the whole program.

### 3. Put the tectonic folder on the user PATH

pandoc is added to PATH by its installer. tectonic is not, because it arrives as
a bare file. Add the folder once, in a PowerShell window:

```powershell
$dir = Join-Path $env:LOCALAPPDATA 'tectonic'
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (($userPath -split ';') -notcontains $dir) {
  [Environment]::SetEnvironmentVariable('Path', "$userPath;$dir", 'User')
}
```

The check makes a second run do nothing. `SetEnvironmentVariable` with `'User'`
writes the per-user value and leaves the system PATH alone, so the change needs
no elevation.

Open a **new** shell before testing. A shell, a terminal or an editor that was
already open keeps the PATH it started with, and the converter it finds does not
change until it restarts.

### 4. Warm the TeX cache once

The first tectonic print downloads the TeX bundle. On this repository it took
about four and a half minutes; later prints take about three seconds. Do it once
with a document, rather than in the middle of a timed build:

```bash
npm run docs:pdf -- docs/ops/store-submission-requirements.md
```

## macOS and Linux

```bash
brew install pandoc tectonic
```

or the equivalent package from the distribution (`apt install pandoc`,
`tectonic` from its own release page). Both land on the PATH by themselves, so
step 3 does not apply. The first print still warms the cache.

## Check that the build picks pandoc

```bash
npm run docs:pdf -- docs/ops/store-submission-requirements.md
```

The run prints a line ending in `-> D:\matrimony\docs\ops\store-submission-requirements.pdf`.
Open the PDF: its first bytes are `%PDF-1.5` when tectonic printed it, and
`%PDF-1.4` when the browser did. That is the quickest way to tell which converter
ran.

```bash
npm run report:build -- --commit <code-commit-sha>
```

`report:build` with no argument refuses to run when the newest commit only
changes documentation, because that commit carries the report and does not
describe code. Documentation means `docs/` and the markdown files at the
repository root, such as `README.md`. Name the code commit, or pass
`--last-code`.

Both commands must finish inside the shared 30 second deadline
(`PDF_TIMEOUT_MS` in `scripts/lib/markdown-doc.mjs`). On a machine where the cache is already warm they take about
three seconds each.

## When it does not print

- **Both commands fall back to the browser.** `pandoc --version` and
  `tectonic --version` must both answer in the shell that runs npm. A PATH that
  was set after the shell started is the usual cause.
- **`'pdflatex' not found` in the output.** pandoc is present but no engine
  answered the probe, so check step 3 and the shell.
- **Many `Overfull` or `Underfull \hbox` warnings.** These are layout notes from
  the TeX engine, not errors. The document is printed.
- **The first print takes minutes.** That is the bundle download, once. Delete
  nothing; the next print reuses the cache.
