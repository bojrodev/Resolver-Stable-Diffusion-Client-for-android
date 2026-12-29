# Resolver · Stable Diffusion for Android

[![Latest release](https://img.shields.io/github/v/release/bojrodev/Resolver-Stable-Diffusion-Client-for-android?label=Release)](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest)
![Android 10+](https://img.shields.io/badge/Platform-Android%2010+-green.svg)
![Forge Neo](https://img.shields.io/badge/Backend-Forge%20Neo-blue)
![ComfyUI](https://img.shields.io/badge/Backend-ComfyUI-blue)
[![GPLv3 license](https://img.shields.io/badge/License-GPLv3-red.svg)](LICENSE)

I built Resolver so I could tweak a prompt and run another batch without going back to my desk or zooming in on a desktop interface.

[Resolver][docs] is a free, open-source Android client for **Stable Diffusion WebUI Forge Neo** and **ComfyUI**. Your PC or hosted GPU runs the models. On your phone, you can watch the images render, pick a result and paint over the part you want to change.

[![Download APK and total downloads](https://img.shields.io/github/downloads/bojrodev/Resolver-Stable-Diffusion-Client-for-android/total?style=for-the-badge&label=Download%20APK&logo=android&color=3DDC84)](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest)
[![Add to Obtainium](https://img.shields.io/badge/Add%20to-Obtainium-673AB7?style=for-the-badge)](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android)
[![Read the docs](https://img.shields.io/badge/Read%20the-Docs-FF9800?style=for-the-badge&logo=readthedocs&logoColor=white)](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/)
[![Support the developer](https://img.shields.io/badge/SUPPORT-Donate-00C853?style=for-the-badge&logo=tether&logoColor=white)](https://bojrodev.github.io)

<table>
  <tr>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/gen-sdxl.webp"><img src="docs/readme/gen-sdxl.webp" width="150" alt="SDXL prompts and generation settings in Forge Neo"></a><br>
      <b>Home / SDXL</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/mp-prompt.webp"><img src="docs/readme/mp-prompt.webp" width="150" alt="Magic Prompt expanding a short idea"></a><br>
      <b>Magic Prompt</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/gen-params.webp"><img src="docs/readme/gen-params.webp" width="150" alt="Forge sampler, scheduler, steps, CFG scale and image dimensions"></a><br>
      <b>Generation Params</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/gen-bottom.webp"><img src="docs/readme/gen-bottom.webp" width="150" alt="Generate, queue, reset and clear buttons in Forge Neo"></a><br>
      <b>Generate Buttons</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/queue.webp"><img src="docs/readme/queue.webp" width="150" alt="Forge batch queue with waiting jobs"></a><br>
      <b>Batch Queue</b>
    </td>
  </tr>
  <tr>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/tab-comfy-loaded.webp"><img src="docs/readme/tab-comfy-loaded.webp" width="150" alt="Loaded ComfyUI workflow with Save and Save As"></a><br>
      <b>ComfyUI Workflow</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/inp-mask.webp"><img src="docs/readme/inp-mask.webp" width="150" alt="Inpaint brush and mask painted over the sun"></a><br>
      <b>Inpainting</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/history.webp"><img src="docs/readme/history.webp" width="150" alt="Image history on Android"></a><br>
      <b>Image Gallery</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/analyze.webp"><img src="docs/readme/analyze.webp" width="150" alt="Analyze an image and reuse its settings"></a><br>
      <b>Metadata Viewer</b>
    </td>
    <td align="center" valign="top" width="20%">
      <a href="docs/html/assets/img/shots/cfg-extensions.webp"><img src="docs/readme/cfg-extensions.webp" width="150" alt="Advanced Control settings for ADetailer, ControlNet and Forge Couple"></a><br>
      <b>Advanced Control</b>
    </td>
  </tr>
</table>

Tap any screenshot to open it at full size.

## What you can do from your phone

- **[Forge Neo][forge]** — Keep separate checkpoints, prompts and settings for SDXL, Anima, Qwen/Z-Image, Flux and Krea.
- **[ComfyUI][comfy]** — Import standard workflow JSON or API exports, edit node inputs and save a copy with **Save As**.
- **[ComfyUI video][video]** — Upload a clip from Android, preview it before generating, then watch the result on loop or save it from fullscreen.
- **[Prompt tools][prompts]** — Adjust tag weights, lock wildcard picks, or expand an idea with [Magic Prompt][magic].
- **[Queue and compare][queue]** — Try up to 12 combinations of settings side by side with the same seed.
- **[Background mode][background]** — Lock your phone and check progress from Android notifications.
- **[Image editing][edit]** — Paint a mask in fullscreen, redraw with img2img or upscale a favorite result.
- **[History][history]** — Replay videos, search images by prompt, checkpoint or date, and reuse generation settings.
- **[Analyze][analyze]** — Read generation settings from an image and tap **Use In** to try them yourself.
- **[Extensions][extensions]** — Use ControlNet, Forge Couple and ADetailer-Neo or Ultimate with compatible Forge setups.

**[Bojro PromptMaster v3][promptmaster]** is my optional 8B model for Magic Prompt. Run it locally in LM Studio or Ollama to turn a short idea into SDXL or Pony tags, or descriptive prompts for Flux, Krea and Z-Image.

## More screenshots

<details>
<summary><strong>ComfyUI and image editing</strong></summary>

<p align="center">
  <a href="docs/html/assets/img/shots/tab-comfy.webp"><img src="docs/readme/tab-comfy.webp" width="31%" alt="ComfyUI workflow import and starter templates"></a>
  <a href="docs/html/assets/img/shots/tab-comfy-controls.webp"><img src="docs/readme/tab-comfy-controls.webp" width="31%" alt="ComfyUI node search, prompts and checkpoint selection"></a>
  <a href="docs/html/assets/img/shots/viewer-send.webp"><img src="docs/readme/viewer-send.webp" width="31%" alt="Image viewer with controls for sending a result to another tool"></a>
</p>

<p align="center">
  <a href="docs/html/assets/img/shots/editor.webp"><img src="docs/readme/editor.webp" width="31%" alt="Crop and edit an image"></a>
  <a href="docs/html/assets/img/shots/inp-img2img.webp"><img src="docs/readme/inp-img2img.webp" width="31%" alt="Image-to-image generation with a source image"></a>
  <a href="docs/html/assets/img/shots/inp-upscale.webp"><img src="docs/readme/inp-upscale.webp" width="31%" alt="Upscale an image by a scale factor"></a>
</p>

</details>

<details>
<summary><strong>Forge models and extensions</strong></summary>

<p align="center">
  <a href="docs/html/assets/img/shots/gen-flux.webp"><img src="docs/readme/gen-flux.webp" width="31%" alt="Flux checkpoint, VAE and text encoders"></a>
  <a href="docs/html/assets/img/shots/gen-qwen.webp"><img src="docs/readme/gen-qwen.webp" width="31%" alt="Qwen model and module settings"></a>
  <a href="docs/html/assets/img/shots/gen-krea.webp"><img src="docs/readme/gen-krea.webp" width="31%" alt="Krea checkpoint and prompt"></a>
</p>

<p align="center">
  <a href="docs/html/assets/img/shots/gen-adetailer.webp"><img src="docs/readme/gen-adetailer.webp" width="31%" alt="ADetailer face detection and mask settings"></a>
  <a href="docs/html/assets/img/shots/gen-controlnet.webp"><img src="docs/readme/gen-controlnet.webp" width="31%" alt="ControlNet image upload and preprocessor"></a>
  <a href="docs/html/assets/img/shots/gen-forgecouple.webp"><img src="docs/readme/gen-forgecouple.webp" width="31%" alt="Forge Couple regional prompts"></a>
</p>

</details>

<details>
<summary><strong>Magic Prompt, LoRAs and styles</strong></summary>

<p align="center">
  <a href="docs/html/assets/img/shots/prompt-history.webp"><img src="docs/readme/prompt-history.webp" width="31%" alt="Recent prompts available for reuse"></a>
  <a href="docs/html/assets/img/shots/mp-describe.webp"><img src="docs/readme/mp-describe.webp" width="31%" alt="Describe an image with tags or a sentence"></a>
  <a href="docs/html/assets/img/shots/cfg-magic.webp"><img src="docs/readme/cfg-magic.webp" width="31%" alt="Magic Prompt settings and model unloading"></a>
</p>

<p align="center">
  <a href="docs/html/assets/img/shots/lora-modal.webp"><img src="docs/readme/lora-modal.webp" width="31%" alt="LoRA selection and favorites"></a>
  <a href="docs/html/assets/img/shots/styles-modal.webp"><img src="docs/readme/styles-modal.webp" width="31%" alt="Saved prompt styles"></a>
  <a href="docs/html/assets/img/shots/wc-editor.webp"><img src="docs/readme/wc-editor.webp" width="31%" alt="Editing a wildcard list"></a>
</p>

</details>

<details>
<summary><strong>History, queue details and PC controls</strong></summary>

<p align="center">
  <a href="docs/html/assets/img/shots/history-search.webp"><img src="docs/readme/history-search.webp" width="31%" alt="Search and select images in History"></a>
  <a href="docs/html/assets/img/shots/queue-details.webp"><img src="docs/readme/queue-details.webp" width="31%" alt="Prompt and settings for a queued job"></a>
  <a href="docs/html/assets/img/shots/backup.webp"><img src="docs/readme/backup.webp" width="31%" alt="Choose which Resolver settings and data to back up"></a>
</p>

<p align="center">
  <a href="docs/html/assets/img/shots/mode-active.webp"><img src="docs/readme/mode-active.webp" width="31%" alt="Advanced Control mode selector"></a>
  <a href="docs/html/assets/img/shots/cfg-bridge.webp"><img src="docs/readme/cfg-bridge.webp" width="31%" alt="Resolver Bridge pairing and model folders"></a>
  <a href="docs/html/assets/img/shots/power-pwk.webp"><img src="docs/readme/power-pwk.webp" width="31%" alt="Bojro Dev Power controls for Forge, ComfyUI and LM Studio"></a>
</p>

</details>

## Set up Resolver

Install the [latest APK][release] on **Android 10 or newer**. You can also [track releases with Obtainium][obtainium]. When updating, install over the existing app to keep your history and settings.

Choose one setup below. For local use, connect your phone and PC to the same trusted network. Keep the PC awake while you generate.

<details>
<summary><strong>Forge Neo on your PC</strong> · Local setup</summary>

1. Put a checkpoint in Forge’s `models/Stable-diffusion` folder.
2. Add the following flags to `COMMANDLINE_ARGS` in `webui-user.bat` or your Forge launcher, then restart Forge.

   ```text
   --listen --api --cors-allow-origins *
   ```

3. On Android, open **Config → Connection → Local → Find PC**. Select your PC or enter its address, such as `http://192.168.1.20`. The default **WebUI** port is `7860`.
4. Open **Generate → Initialize Engine**, choose a model tab and checkpoint, enter a prompt and tap **Generate**.

[Find your PC’s address and troubleshoot the connection][setup]

</details>

<details>
<summary><strong>ComfyUI on your PC</strong> · Local setup</summary>

1. Add these flags to your ComfyUI launch command and restart the server.

   ```text
   --listen --enable-cors-header *
   ```

2. In **Config → Connection → Local**, enter your PC’s LAN address and check the **Comfy** port. The default is `8188`.
3. Turn on **Config → Interface → Visible tabs → COMFY**. Open **COMFY** in the dock to connect.
4. Pick **Starter Workflow** or **Import Workflow · JSON**. Choose an installed checkpoint, enter your prompt and tap **Generate**.

Connect before importing a workflow with custom nodes so Resolver can read their inputs. [Workflow guide][comfy]

</details>

<details>
<summary><strong>Remote access</strong> · Hosted GPU, Cloudflare Tunnel or ngrok</summary>

Use a protected HTTPS endpoint. Keep local server ports and the Dev Power dashboard off the public internet.

Open **Config → Connection → Remote**. Enter the server’s API base URL, including any path prefix such as `/comfy`. Leave off `/prompt` and `/ws`.

- **Forge Neo** — Set **Forge URL**, configure Cloudflare Zero Trust if needed and tap **Generate → Initialize Engine**.
- **ComfyUI** — Set **ComfyUI URL**, select the matching authentication method and tap **Test ComfyUI**. Enable **COMFY** under **Config → Interface → Visible tabs**.

Fill in only the service you use. Save a **Connection profile** to switch between home and remote servers. [Remote setup guide][remote]

</details>

**Looking for more settings?** Tap **Config → Mode selector** and hold the CPU icon until **Advanced Control** turns on. Switching back to **Simple** keeps your settings.

## Optional tools

You can generate images with Forge Neo or ComfyUI alone.

<details>
<summary><strong>Resolver Bridge</strong> · Download models directly to your Forge PC</summary>

In Advanced Control, turn on **Config → Interface → Show browser** to [browse Civitai and Hugging Face][models]. Pair once to send downloads straight to Forge and manage files from your phone.

1. Stop Forge Neo and [download resolver-bridge.zip][bridge-zip] on the PC.
2. Extract the ZIP into Forge’s `extensions` folder. Check that `extensions/resolver-bridge/scripts/bridge.py` exists, then restart Forge.
3. On the PC, open Forge at `http://127.0.0.1:7860` and select **Resolver Bridge → Pair a phone**.
4. On Android, open **Config → Connection → Scan QR**. Scan the code and confirm the address, or enter the eight-character code and tap **Pair**.

Grant permission on the PC if you want the phone to manage extensions or restart Forge.

[Bridge setup and permissions][bridge] · [Source and MIT license](extensions/resolver-bridge/)

</details>

<details>
<summary><strong>Bojro Dev Power</strong> · Start and stop PC apps from Android</summary>

1. Install [BojroDevPower-v7-Setup.exe][power-exe] on 64-bit Windows 10 or 11.
2. In **Service Paths**, select the launchers for Forge Neo, ComfyUI or LM Studio. Tick **On** for the services you want and save.
3. Match **Config → Connection → Local ports → Wake** to the PC’s API port (default `5000`).
4. Leave Dev Power running in the tray. In **Generate**, tap **Power** to start the enabled services or **PWK** to control one at a time.

Keep the Wake port private. Anyone who can reach it can control the enabled services. [Dev Power guide][power]

</details>

<details>
<summary><strong>Magic Prompt</strong> · Turn an idea or an image into a prompt</summary>

Choose a source separately for **Prompt** and **Describe**. Neither requires Resolver Bridge.

- **Local** — Run LM Studio (`1234`) or Ollama (`11434`) on your PC. Set **Config → Connection → Local ports → LLM**, then choose a model in **Magic Prompt → Settings → Link**.
- **API** — In Advanced Control, open **Connection → Magic Prompt · LLM API** to set up OpenAI, Gemini, Claude, OpenRouter or a compatible provider.
- **External** — Use **Copy & Open** to take the instructions to a chat app, then **Paste result** in Resolver. No API key needed.

For local text prompts, load a [Bojro PromptMaster v3 GGUF][promptmaster] in LM Studio or Ollama. **Describe** needs a separate vision model. Enable **Unload before images** to free GPU memory before generation.

[Magic Prompt guide][magic]

</details>

## Development

Run `npm install`, then `npx cap sync` and `npx cap open android` to open the project in Android Studio.

Resolver is licensed under [GPLv3](LICENSE). Resolver Bridge uses the [MIT license](extensions/resolver-bridge/LICENSE).

[docs]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/
[release]: https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest
[obtainium]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/getting-started.html#obtainium
[forge]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/generate.html
[comfy]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/comfyui.html
[video]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/comfyui.html#video
[prompts]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/prompting.html
[queue]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/queue.html
[background]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/background.html
[edit]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/inpaint.html
[history]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/history.html
[analyze]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/analyze.html
[extensions]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/extensions.html
[setup]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/getting-started.html
[remote]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/remote.html
[models]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/model-downloads.html
[bridge]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/resolver-bridge.html
[power]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/dev-power.html
[magic]: https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/magic-prompt.html
[bridge-zip]: https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest/download/resolver-bridge.zip
[power-exe]: https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest/download/BojroDevPower-v7-Setup.exe
[promptmaster]: https://huggingface.co/bojrodev/BojroPromptMaster_uncensored_v3-8B
