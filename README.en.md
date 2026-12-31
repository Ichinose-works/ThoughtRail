<p align="center"><img src="src-tauri/icons/128x128.png" width="80" height="80" alt=""></p>
<h1 align="center">ThoughtRail</h1>
<p align="center">Write it down now, sort it out later. A local writing app and idea library for Windows.</p>
<p align="center"><a href="README.md">简体中文</a> · <a href="#download-and-install">Download and install</a> · <a href="CHANGELOG.en.md">What’s new</a> · <a href="LICENSE">MIT</a></p>

When another idea turns up halfway through a sentence, start a short draft without a title. Later, find it again by folder, tag or search, read several notes as one page, and set passages aside in a side draft.

- **Write.** One document at a time, a whole folder as one continuous page (Flow), or nothing but the text (Focus). With several windows, images, Markdown and autosave.
- **Organize.** Keep documents in folders or anthologies. Set aside passages you don’t need right now: they are only hidden, keep their place in the text, and can be put back any time.
- **Look back.** Search the full text, read earlier versions, and use AI for titles and semantic search if you want to. Other tools can rearrange folders through the [local organizing interface](docs/EXTERNAL_AGENT.md) (in Chinese).

The interface is available in English and Simplified Chinese. The English version is new; if something reads oddly, please [open an issue](https://github.com/Ichinose-works/ThoughtRail/issues).

## Download and install

1. Open [Releases](https://github.com/Ichinose-works/ThoughtRail/releases) and download `ThoughtRail_VERSION_x64-setup.exe` from the Assets of the latest version. You need 64-bit Windows; it is tested on Windows 11.
2. Double-click to install. It installs for the current user only and needs no administrator rights. If Microsoft WebView2 is missing, the installer downloads it.
3. Open it and write. The first run creates a library in `Documents\ThoughtRail`. To keep it somewhere else, press Ctrl+K and look for “Switch library…”, where you can create a library or open an existing one.

A new installation follows the display language of Windows. To change it, go to Settings › Appearance › Language and reopen the window.

**The installer is not code-signed.** Windows may show “Windows protected your PC” when you download or run it. Make sure the file came from the page above, then choose “More info” and “Run anyway”. To check the file, run `Get-FileHash path-to-file` in PowerShell and compare the result with the `.sha256` file on the same page.

**Upgrading.** Close ThoughtRail, copy the whole library folder as a precaution, then run the new installer. It installs over the old version. Don’t open the same library with an older version afterwards.

**Restoring a backup.** The app can test a backup, but there is no one-click restore. Close every ThoughtRail window first, then do one of these:

- **From a copy of the whole folder.** Rename the current library folder, then put the copy in its place under the original name. If both are present, the app refuses to open the second one.
- **From the app’s own backup.** Copy the whole library folder first. Find the `.sqlite3` file you want in the library’s `backups` folder and use a copy of it to replace `vault.sqlite3` in the library. If `vault.sqlite3-wal` and `vault.sqlite3-shm` are next to it, delete them.

Uninstalling doesn’t delete the library folder.

## Your data

Documents are stored in a library on your PC. Before you turn on an external AI service, check which service it is and what is sent. The app backs up inside the library regularly, and you can back up at once in Settings › Library and backup. To be safe against a failed disk, also copy the whole library folder somewhere else.

When you [report a problem](https://github.com/Ichinose-works/ThoughtRail/issues), include your Windows version, the ThoughtRail version, the steps, what you expected and what happened. “Record what just went wrong” helps to find the cause. Look at the export before you attach it, and don’t upload private documents, library files, keys, full logs or uncovered screenshots.

## Development

The front end uses React, TypeScript and CodeMirror; the desktop side uses Tauri 2, Rust and SQLite. The [build instructions](README.md#从源码运行开发版) and [developer notes](AGENTS.md) are in Chinese. Interface text is written in Chinese in the source, and its English is in [`src/i18n`](src/i18n).

## License

ThoughtRail’s own code is under the [MIT](LICENSE) license. The bundled [libsqlite3-sys](src-tauri/vendor/libsqlite3-sys/LICENSE) and [SQLCipher](src-tauri/vendor/libsqlite3-sys/sqlcipher/LICENSE) keep their own licenses. For the installer template and the CodeMirror patch, see the [third-party notices](THIRD_PARTY_NOTICES.md).
