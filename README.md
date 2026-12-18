# Assili AI 3.0

A free desktop AI app for Windows, Mac and Linux: chat, code, games, websites and pictures.
It works with no key, using AI on your own computer through Ollama, and can also use FreeLLMAPI,
your Claude plan, or your own API keys. Site: https://assili-ai.vercel.app

## Download
Get the newest version from [Releases](https://github.com/BearforceStrength/assili-ai/releases/latest):
- **Windows:** Assili-AI-Setup.exe (Intel, AMD and ARM)
- **Mac:** Assili-AI-mac-arm64.zip (Apple silicon) or Assili-AI-mac-x64.zip (Intel)
- **Linux:** AppImage or .deb, x64 or ARM

The apps aren't signed yet, so Windows SmartScreen and macOS show a warning the first time.
On Windows press **More info**, then **Run anyway**. On a Mac, right-click the app and choose **Open**.

## What's new in 3.0
- New name and icon: Assili AI. Old ClaudeMac chats and settings are copied over on first run.
- Free AI with no key: setup installs Ollama and the model that fits the computer's memory.
- Plugins menu: Careful Coder, Game Studio, Website Pro, Test Writer, Explain Simply, Browser Control, Live Library Docs.
- First-run setup on Windows, Mac and Linux.
- Jarvis: replies read out loud in a deep voice, a greeting by name, and an optional unread-email brief from your own inbox (IMAP with an app password; mail stays on your computer).
- Hacker theme: green-on-black terminal look, next to System, Light and Dark.

## What's new in 2.2

- A real Windows installer, Assili-AI-Setup.exe. It installs for you only (no admin), adds Assili AI to the Start menu and the desktop, and can be pinned to the taskbar. Your chats in %APPDATA%\Assili AI carry over, and uninstalling keeps them.
- Only one Assili AI window opens; starting it again brings the open one forward.
- Pictures switch models by themselves: when an image model is at its free limit or busy, Assili AI tries the next one, rests the limited one for 30 minutes, and puts the one that worked first next time.

## What's new in 2.1
- **Pictures:** ask for a drawing, photo or logo ("draw a dragon over a castle"), or press the picture button, and the app makes it with FreeLLMAPI's image models (`/v1/images/generations`). Save it, show it in its folder, or press **Use this picture** and say how to change it. Needs an image model turned on in FreeLLMAPI (for example Cloudflare FLUX or AI Horde). **Answer in chat instead** sends the message to Claude when you meant code or an SVG.
- **Attach files:** paste, drop or use the paperclip. Claude reads them; pictures go to a model that can see.
- **Better games and websites:** stronger built-in design and game guidance, a preview you can resize, reload, save or open in its own window. Games can keep a best score in the preview, and when a page throws an error, a blue bar shows it with **Ask Claude to fix it**.
- **Smarter picking:** Smart pick now learns on your computer. A model that just failed is skipped for a while, models that keep working move up, and your 👍 or 👎 on a reply counts most for that kind of task. If FreeLLMAPI's dashboard shares its intelligence and speed ranks, those count too. Image, audio and embedding models are never picked for chat.
- The .exe now has the Assili AI icon and name.

## Earlier (2.0)
- Smart pick sorts each message into coding, reasoning, writing, images, quick chat or general and sends it to the best ready model, falling back to the next one and then FreeLLMAPI's own router.
- You can still pick FreeLLMAPI Auto or one fixed model.
- Errors and failed steps are shown in blue instead of red.

## Run from source
    npm install
    npm start

## Tests
    npm test                      # model picking, learning, pictures and message handling
    xvfb-run -a node e2e/drive.js # the whole app against a fake FreeLLMAPI and a fake Claude Code (Linux)

## Build the Windows app

`npx electron-builder --win nsis --x64 --arm64 --publish never` makes release/Assili-AI-Setup.exe. On Linux without wine, set CLAUDEMAC_NO_WINE=1 and patch app-builder-lib's NsisTarget.js to read the uninstaller with UninstallerReader (see build notes).

    npx electron-builder --win portable --arm64   # release/Assili AI-arm64.exe
    npx electron-builder --win portable --x64     # release/Assili AI-x64.exe

The app reads the FreeLLMAPI address and key from Claude Code's own settings (`%USERPROFILE%\.claude\settings.json`, `env.ANTHROPIC_BASE_URL` and `env.ANTHROPIC_AUTH_TOKEN`), and falls back to http://127.0.0.1:31415. Chats are kept in `%APPDATA%\Assili AI\chats.json`, the same place as before. Made pictures go in `%APPDATA%\Assili AI\images`, attachments in `%APPDATA%\Assili AI\attachments`, and what Smart pick has learned in `%APPDATA%\Assili AI\model-stats.json`.

## Phone version

Open [assili-ai.vercel.app/app](https://assili-ai.vercel.app/app/) on a phone and add it to the home screen. It runs in the browser, so it has no installer.

- **No key:** free AI and pictures from Pollinations.ai, with their limits (about one message every 30 seconds and 100 a day per network, pictures one every 45 seconds at 768 px).
- **On the phone:** an optional small AI (Qwen3 0.6B through WebLLM, about 1.4 GB once) that runs with no internet. It needs a browser with WebGPU.
- **Your own keys:** Claude, OpenAI (GPT) and OpenRouter. Keys are kept in that browser only and sent only to their own company.
- **Not on the phone:** Claude Code, Ollama, FreeLLMAPI and the email greeting, which need a computer.

Test it with `xvfb-run -a npx electron e2e/web-app.js` (uses mock AI services).

## Publishing a new version

1. Push the changes to `main`.
2. On GitHub, open **Releases**, press **Draft a new release**, type a new tag like `v3.1.0` and press **Publish release**.
3. The **Build installers** workflow builds the Windows, Mac and Linux installers and attaches them to that release, about 15 to 30 minutes later. The app takes its version from the tag.

The download buttons on the website always point to the newest release, so they need no change.
