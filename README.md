# Asset Maker (アセットメーカー)

Turn a flat illustration into clean, game-ready assets and a moving character, right in your browser.

**English** | [日本語](README.ja.md)

![30-second tour: remove a background, trace to SVG, reduce colors, rig a layered PSD and export](docs/media/assetmaker-intro.webp)

[Video (MP4, 30 s)](docs/media/assetmaker-intro.mp4) · [Open the app](https://rii2.github.io/assetmaker/)

> **The app's interface is currently in Japanese only.**

## What you can do in the browser

No server, no account.

- **Open** PNG, JPEG, WebP, TIFF, layered PSD and many other formats (via ImageMagick compiled to WebAssembly).
- **Remove a plain background** by color, or extract line art and fill flat colors into it.
- **Enlarge** an image, **reduce its colors**, and **trace it to vector shapes** (SVG, PDF, EPS, DXF).
- **Work with layers and parts:** open a PSD and process single layers, or split a flat image into named parts by color area, brush or lasso.
- **Animate a character:** name your PSD layers (`face`, `eye_L`, `arm_R`, …), let the bones be fitted, pick a motion, and export GIF, APNG, MP4, sprite sheets, a Godot or web-game package, or PSD.
- **Make a short video** with characters, lines and camera cuts, exported as MP4.
- **Relight** a picture and create a normal map.
- **Batch process** many images.
- **Check files before delivery:** compare them with your own rules (size, format, transparency, names, resolution), see what fails and why, and save fixed copies. Originals are not changed.
- **Keep a record of AI use:** the steps that used AI inside the app are remembered and can be saved as a one-page statement.

## What needs the local AI server

These run on your own computer through a small Python server in [`ai-server/`](ai-server/README.md) (Japanese docs). It is developed on Windows.

- Higher-quality restoration and upscaling (Real-CUGAN, Real-ESRGAN)
- AI background removal (ISNet, anime)
- Click-to-select parts (SAM 2.1)
- Splitting a whole drawing into layered parts in one step (See-through, needs a GPU)

The server also has features that need a GPU or extra software, such as inpainting, in-between frames, voice lines and ComfyUI workflows. See [`ai-server/README.md`](ai-server/README.md).

Engines and model files are **not included**. The default paths in `ai-server/config.default.toml` point at the author's machine, so put your own in `ai-server/config.local.toml`.

The server only accepts pages opened from `localhost` / `127.0.0.1` on ports 5173 and 5180. Run the app locally to use it.

## Run it locally

You need [Node.js](https://nodejs.org/) 22.12 or newer (CI uses 24).

```bash
git clone https://github.com/Rii2/assetmaker.git
cd assetmaker
npm ci
npm run dev
```

Open <http://localhost:5173>.

Optional AI server (needs [uv](https://docs.astral.sh/uv/) and Python 3.12):

```bash
cd ai-server
uv sync
uv run python -m assetmaker_ai setup --download   # fetches Real-CUGAN (checksum verified)
cd ..
npm run dev
```

On Windows, `npm run dev` starts the server for you. Elsewhere, run `uv run python -m assetmaker_ai serve` inside `ai-server/` in a second terminal.

## Characters on this PC

Put saved characters (`.amchar`) in a folder, and they appear in step 1 of the Character workspace when you open the app with `npm run dev` or `npm run preview`. One click opens them.

- The folder is `my-characters/` at the top of this repository (create it yourself). To use another folder, set the environment variable `ASSETMAKER_CHARACTERS`.
- Only `.amchar` files directly inside the folder are listed (up to 200, by name). A `.png` or `.webp` with the same name becomes the thumbnail.
- They are listed only when you open the app on `localhost`, `127.0.0.1` or `[::1]`, never on the public page.
- `my-characters/` is in `.gitignore`, so your art stays out of git.

## Use from Claude Code

[`tools/mcp/`](tools/mcp/README.md) (Japanese docs) is a small local MCP server: ask Claude Code to cut out, restore, reduce colors, vectorize, export or check a folder of images, with the same calculations as the batch screen. It reads and writes only inside folders you choose. It needs Node.js 22.6 or newer; the AI steps also need the AI server.

## Privacy

- In the browser, your images are processed on your device. The app has no analytics and no upload endpoint.
- When you run the app on your own computer, it looks for the AI server at `http://127.0.0.1:5181`. On the public page it does not look until you press something that needs AI (or the AI status chip at the bottom); your browser may then ask for permission to access your local network. You can refuse it; the in-browser tools still work.
- With the AI server running, images go to it (and, for features that use them, to ComfyUI or a voice engine) on the same computer. Model files are downloaded only when you run a setup step or press install. Custom ComfyUI workflows do whatever their nodes do.
- With the Claude Code tools, an image is sent to Claude when the `view_image` tool is used, or when Claude Code opens the file itself. The other tools return text such as file names, sizes and check results.
- Drafts and settings are stored in your browser's storage.
- The hosted page is served by GitHub Pages, which receives ordinary page requests.

## Development

```bash
npm test          # vectorizer accuracy tests
npm run test:all  # all unit tests
npm run build     # type-check and build to dist/
npm run e2e       # browser tests (Windows + Microsoft Edge, about 50 minutes)
```

## Credits and license

Asset Maker is built on [**Vectorize**](https://github.com/WakifRajin/vectorize) by [Azwad Wakif Rajin](https://github.com/WakifRajin), which provides the original vectorizer and editor. Thank you.

The code is released under the [MIT License](LICENSE).

Main components:

| Component | License |
| --- | --- |
| [ImageMagick](https://imagemagick.org/) via [`@imagemagick/magick-wasm`](https://github.com/dlemstra/magick-wasm) (bundles other libraries, some LGPL) | Apache-2.0 and others |
| [TensorFlow.js](https://github.com/tensorflow/tfjs) | Apache-2.0 |
| [UpscalerJS](https://github.com/thekevinscott/UpscalerJS) and its ESRGAN-slim models (`public/models`) | MIT |
| [ag-psd](https://github.com/Agamnentzar/ag-psd) | MIT |
| [d3-hierarchy](https://github.com/d3/d3-hierarchy) | ISC |

Models used by the AI server are installed separately and have their own terms. Borrowed ideas and externally called programs are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) (Japanese).

The character in the video was drawn with simple shapes for this demo.
