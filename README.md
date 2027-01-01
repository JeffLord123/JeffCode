# JeffCode

JeffCode is a code editor for designers, built on [VS Code](https://github.com/microsoft/vscode) (Code - OSS, MIT).
It keeps everything VS Code does and focuses on visual front-end work:

- Integrated browser with element selection, DevTools and console
- Extensions from [Open VSX](https://open-vsx.org)
- [Claude Code](https://code.claude.com/docs/en/vs-code) as the agent (offered on first launch)
- Design panel beside the page: Components tree, Figma-like controls for layout, spacing, typography and colors, live preview, and an Apply button that hands the changes to Claude Code

Upstream's original README is kept in [README.vscode.md](README.vscode.md).

## Install

Download the latest build from [Releases](https://github.com/JeffLord123/JeffCode/releases).

- **Windows:** run `JeffCode-Setup-<version>-win32-x64.exe`. SmartScreen may warn because the app is unsigned: "More info" then "Run anyway".
- **macOS:** unzip `JeffCode-<version>-darwin-arm64.zip` (Apple Silicon) or `JeffCode-<version>-darwin-x64.zip` (Intel), move `JeffCode.app` to Applications, then run once:

  ```sh
  xattr -cr /Applications/JeffCode.app
  ```

To update on macOS (the unsigned app cannot update itself), run in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/JeffLord123/JeffCode/jeffcode/scripts/jeffcode-update.sh | sh
```

It installs the latest release for your Mac, quitting and reopening JeffCode. Add a version to install that one instead: `... | sh -s 0.5.1`. On Windows, JeffCode downloads updates itself and offers to restart.

JeffCode stores its settings and extensions in `~/.jeffcode`, separate from VS Code and Cursor.

## Design tools

Open the integrated browser with the globe button of the title bar, then open your site. Pages show at 100% (1 CSS pixel = 1 pixel) whatever the zoom of the interface; "Reset Zoom" comes back to 100%. The design tools are the buttons at the right of the address bar:

- **Open Integrated Browser** (globe) opens another browser tab.
- **Design Panel** opens the panel beside the page.
- **Select Element to Design** (`Ctrl+Shift+C`) lets you click an element in the page.
- **Rulers** shows graduated rulers along the top and left of the page, in pixels of the page. Drag from a ruler onto the page to add a guide. Drag a guide to move it, back onto its ruler to remove it, or hover it and press Delete. Right-click a ruler to clear the guides. The arrow next to the button sets the exact size of the page: 1368 × 768 and other usual sizes, a size you type (**Custom Page Size**), or the whole room (**Fill the Browser**). A page larger than the browser is shrunk to fit, its size does not change. With a set size, drag the right or bottom edge of the page to resize it: slowly, it moves one pixel at a time.
- **Measure** works like Figma's measure tool. Hover an element to see its size and its distances to its neighbours and its parent. The cursor snaps to the borders of elements: drag from a border to place a measurement, which stays and follows layout changes. Hover a placed measurement to move it or delete it. The arrow next to the button chooses what is shown on every element: gaps and padding (by default), margins, components and their size, font sizes. Escape leaves the tool. Measurements stay sharp when the page is zoomed in.
- **Mirror Mode** shows your site as it is in the last commit on the left, and with your uncommitted changes on the right, side by side. The left side is the real site, not a picture: JeffCode copies the last commit to `~/.jeffcode/mirror` (a git worktree), installs its dependencies when they change, and starts it with the same command as your site on another port. On Linux, macOS and WSL, it loads nvm when installed and switches to the Node.js version of the project (`.nvmrc`, `.node-version`, or `engines.node` in `package.json`). A command you change from the arrow's menu is kept and wins over the one found in your terminals. Ports set in your `.env` files (`VITE_PORT=3111`, `VITE_PROXY_PORT=4111`…) get other values in the copy's environment, which Vite and dotenv prefer to the files: the one of your site's port from the start, the others when the copy finds them taken. A port written in the code is moved in the copy's files only. Your repository is never changed. Each side is used on its own; move either tab to another group or window as you like. Without uncommitted changes, the right side says so. The arrow next to the button chooses another commit, branch or tag for the left side (it then stays on it instead of following new commits; pick "Last Commit" to follow them again), turns on Sync Navigation (a page opened on one side opens on the other; changes after `#`, such as a map position, are not followed) or Sync Page Scrolling, shows the terminal of the copy, or changes its start command.

Edit values in the **Design** or **CSS** tab: the page updates live. Drag a field's icon sideways to scrub a value, or use the arrow keys (Shift for steps of 10). The bar at the bottom counts your changes: **Reset** undoes them, **Copy CSS** copies them as CSS, **Apply** opens Claude Code with a ready-to-send prompt describing them so it can update the source code.

## Claude Code

On first launch JeffCode offers to install the Claude Code extension. You can also install it from the Extensions view (search "Claude Code", publisher Anthropic). Sign in with your Claude account.

## Local agents

The robot button at the top right, next to the browser, opens the **Local Agent** panel: a conversation with a model installed in [LM Studio](https://lmstudio.ai), which works in the project you have open. JeffCode starts the server of LM Studio and loads the model when needed. The model stays on your computer, and costs nothing. The agent is offline unless you turn the Internet on.

- **Tabs:** the + at the top opens another conversation, next to the first one. Each tab keeps its model, its agent and its permissions, and works on its own. A turning circle means that the agent works, a question mark that it waits for you, a dot that it finished while you were elsewhere. Drag a tab to move it, or press Ctrl+Shift with the left or right arrow. The tabs open again with the project, in the same order. Two tabs on the same model share it; two different models work at the same time when the memory has room for both. Otherwise the second one waits until the first one is done.
- **Model:** the list at the top shows the size of each model, the largest first, whether it sees pictures (eye) and whether it needs more graphics memory than what is free now, its context included.
- **Counters:** the load and temperature of the graphics card, its memory, the processor and the memory, as graphs of the last minute or as gauges: click them to change. The share of the agent has its own color; for the loads, it is an estimate. The graphics card is shown for NVIDIA cards only.
- **Settings:** the gear holds the settings of the model (size of the context, share on the graphics card, thinking) and of the agent (Internet, counters, when the memory is freed, language of the dictation). On the graphics card, *Automatic* puts the whole model there when it has room with its context; otherwise LM Studio chooses. It is careful: when a large context is said not to fit by little, *Custom* at 100% may still work. The number of processor threads can only be changed in LM Studio.
- **Thinking:** off by default, because it makes a local model much slower. The choices are the ones the model offers.
- **Context:** the circle above the text field fills up with the conversation. Click it to see what takes the room, and to compact the conversation: the model then works from a summary, and you keep seeing everything. The JeffCode agent does it by itself when the context is almost full. Claude Code always gets at least 64k.
- **Internet:** off by default. When it is on, the JeffCode agent searches with DuckDuckGo and reads web pages: what it looks for then leaves your computer. It asks before it opens an address that comes neither from you nor from a search, and never opens the ones of your computer or local network. Claude Code can only read pages, and asks each time. Commands can reach the network whatever this setting says, and are always asked for.
- **Agent:** *JeffCode* is neutral and light: the model with a few tools to read, search and change files and to run commands. It knows the project from the start: the notes written for agents (`AGENTS.md` or `CLAUDE.md`, or else the `README.md`), the main folders and the last commits. *Claude Code* uses the method of Claude Code on your local model; it needs the Claude Code extension, and takes much more of the context of the model. The panel turns orange with it. Your other Claude Code sessions keep using your Claude account.
- **Permissions:** *Ask First* asks before any change. *Edit Freely* changes the files of the project without asking. *Read Only* looks at the project to answer, and can neither change a file nor run a command. *Chat Only* does not see the project, only the files you give it. Commands, and anything outside of the project, are always asked for.
- **Files:** drop them anywhere on the panel, paste them, or use the + button: pictures of any usual format (photos of phones, raw photos, TIFF and Photoshop included), PDF and text files. Type `@` to give a file of the project, whatever the permissions: it turns into a badge once it is recognized. A click on a picture shows it larger.
- **Going back:** the arrow of a message undoes everything the agent did since then, files included, or only the conversation. Files that it created go to the trash, and those that appeared while it was running a command are listed first, for you to decide. What commands changed, moved or deleted is not put back, and projects of more than 20,000 files are not followed during commands.
- **Messages in line:** what you send while the agent works waits above the text field, and leaves once it is done. Each message can be changed, deleted, or sent now, which stops the current answer. They wait for you when the agent was stopped or failed, and are not kept when the tab or the window closes.
- **Previous messages:** the up arrow in the text field brings back what you wrote before, in this conversation and then in the other tabs. The down arrow comes back to what you were writing.
- **Language:** above the text field, the language the agent is told to answer in, which is also the one of the dictation. The panel tells when a model does not follow it.
- **Conversations:** they stay on your computer, one file each. The settings tell how many there are and what room they take in all your projects, open their folder, and choose how long to keep them after their last message: always by default.
- **Dictation:** the microphone button writes what you say, with [Whisper](https://github.com/ggml-org/whisper.cpp) on this computer. The speech model is downloaded the first time (about 580 MB). On macOS, install the program first with `brew install whisper-cpp`.

The memory of a model that JeffCode loaded is freed after 15 minutes without a message (`jeffcode.localAgent.freeMemoryAfter`), when another model needs the room, or when the window closes. `jeffcode.localAgent.contextLength` sets the context of the models you did not change in the panel (65,536 tokens by default). Agents work on folders of your computer, not in WSL or SSH windows.

## WSL and SSH

Microsoft's Remote extensions only run in Microsoft's VS Code. JeffCode supports their open-source counterparts from Open VSX instead:

- **WSL:** install "Open Remote - WSL" (`jeanp413.open-remote-wsl`), then click the remote button at the bottom left of the window and pick your distribution.
- **SSH:** install "Open Remote - SSH" (`jeanp413.open-remote-ssh`).

On first connection the extension downloads the JeffCode server (`jeffcode-reh-linux-x64.tar.gz`) from the GitHub release that matches the app, so the app and the server must come from the same release. The server is built on Ubuntu 24.04 and needs glibc 2.39 or later on the Linux side.

## Build from source

Requirements: Node.js version from [.nvmrc](.nvmrc), pnpm version from `packageManager` in [package.json](package.json), Python 3, and on Windows Visual Studio Build Tools 2022 with the C++ workload and Spectre-mitigated libraries.

```powershell
# Windows: put the right Node/pnpm first on PATH for this shell
. .\scripts\jeffcode-env.ps1
pnpm install --frozen-lockfile
pnpm run compile
.\scripts\code.bat
```

```sh
# macOS
pnpm install --frozen-lockfile
pnpm run compile
./scripts/code.sh
```

Before a release, describe it in [releaseNotes.ts](src/vs/workbench/contrib/jeffcode/common/releaseNotes.ts): JeffCode shows it once after the update, and again from the "What's New" button at the bottom right. Without an entry for the release, nothing is shown.

Packaged builds for Windows and macOS are produced by [.github/workflows/jeffcode-release.yml](.github/workflows/jeffcode-release.yml) when a `jeffcode-*` tag is pushed.

## Updating to a new VS Code version

```sh
git fetch upstream tag <version> --no-tags
git merge <version>
```

JeffCode-specific code lives in `src/vs/workbench/contrib/jeffcode/`; changes to upstream files are kept minimal and marked with `JeffCode:` comments.
