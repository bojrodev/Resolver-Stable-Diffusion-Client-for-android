# Resolver · Stable Diffusion for Android

[![Latest release](https://img.shields.io/github/v/release/bojrodev/Resolver-Stable-Diffusion-Client-for-android?label=Release)](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest)
![Android 10+](https://img.shields.io/badge/Platform-Android%2010+-green.svg)
![Forge Neo](https://img.shields.io/badge/Backend-Forge%20Neo-blue)
![ComfyUI](https://img.shields.io/badge/Backend-ComfyUI-blue)
[![GPLv3 license](https://img.shields.io/badge/License-GPLv3-red.svg)](LICENSE)

[Resolver](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/) is a free, open-source Android client for Stable Diffusion WebUI Forge Neo and ComfyUI. Generate, queue, edit, and review images while your PC runs the models.

[![Download APK and total downloads](https://img.shields.io/github/downloads/bojrodev/Resolver-Stable-Diffusion-Client-for-android/total?style=for-the-badge&label=Download%20APK&logo=android&color=3DDC84)](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest)
[![Add to Obtainium](https://img.shields.io/badge/Add%20to-Obtainium-673AB7?style=for-the-badge)](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android)
[![Read the docs](https://img.shields.io/badge/Read%20the-Docs-FF9800?style=for-the-badge&logo=readthedocs&logoColor=white)](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/)
[![Support the developer](https://img.shields.io/badge/SUPPORT-Donate-00C853?style=for-the-badge&logo=tether&logoColor=white)](https://bojrodev.github.io)

<a href="https://www.youtube.com/watch?v=nvFnQ-r9-KQ"><img src="docs/html/assets/img/behind-resolver.webp" width="600" alt="Watch Stable Diffusion from Bed on YouTube"></a>

**[Watch the 3-minute demo](https://www.youtube.com/watch?v=nvFnQ-r9-KQ)** · [Connect to Forge Neo](https://www.youtube.com/watch?v=nvFnQ-r9-KQ&t=84s) · [Edit a ComfyUI workflow](https://www.youtube.com/watch?v=nvFnQ-r9-KQ&t=144s)

<table>
  <tr>
    <td align="center"><img src="docs/html/assets/img/shots/gen-sdxl.webp" width="190" alt="Forge generation with the SDXL tab selected"><br><b>Forge generation</b></td>
    <td align="center"><img src="docs/html/assets/img/shots/tab-comfy-controls.webp" width="190" alt="Model and LoRA controls for an imported ComfyUI workflow"><br><b>ComfyUI workflows</b></td>
    <td align="center"><img src="docs/html/assets/img/shots/cfg-extensions.webp" width="190" alt="Per-model extension controls in Advanced Control"><br><b>Advanced Control</b></td>
  </tr>
</table>

## Get started

On Android 10 or newer, install the latest APK directly or [track APK releases with Obtainium](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/getting-started.html#obtainium). Resolver handles OTA patches in the app.

On your PC, start one of these backends on a trusted local network.

**Forge Neo (port 7860)** — add these flags to `COMMANDLINE_ARGS` in `webui-user.bat`, then restart Forge.

```text
--listen --api --cors-allow-origins *
```

**ComfyUI (port 8188)** — append these flags to your launch command or Windows launcher, then restart ComfyUI.

```text
--listen --enable-cors-header *
```

In **Config → Connection**, tap **Find PC** or enter your LAN address. Save profiles to switch servers. [Setup and troubleshooting](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/getting-started.html)

**Remote ComfyUI** — In **Config → Connection → Remote**, enter your hosted server or tunnel’s HTTPS base URL, choose ComfyUI authentication, then tap **Test ComfyUI**. Works independently of Forge and Resolver Bridge. [Cloudflare Access, ngrok and hosted setup](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/remote.html)

## Resolver Bridge · optional for Forge Neo

[Browse Civitai and Hugging Face](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/model-downloads.html) in **Config → Advanced Control → Interface → Show browser**. Pair your PC to download and manage models. You can also grant permission to manage Forge extensions and restart Forge.

1. Stop Forge and [download Resolver Bridge](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest/download/resolver-bridge.zip) from the latest release. Extract the ZIP into Forge’s `extensions` folder and restart Forge.
2. On the PC, open **Resolver Bridge → Pair a phone**. In Resolver 3.3+, enable **Advanced Control** and open **Connection → Scan QR**.

[Setup, permissions and updates](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/resolver-bridge.html) · [Bridge source and MIT license](extensions/resolver-bridge/)

## What you can do

- **Generate and queue** with SDXL, Anima, Qwen/Z-Image, Flux, or Krea on Forge Neo. Compare up to 12 variations and recover interrupted batches.
- **Build prompts** with LoRAs, variants, styles, and wildcards. Lock wildcard picks for reuse or import wildcard packs from Civitai.
- **Run ComfyUI workflows** from standard editor JSON, API exports or built-in SDXL, SD 1.5 and image-to-image starters. [Import guide](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/comfyui.html#template)
- **Edit and reuse images** with inpainting, img2img, and upscaling. Browse History, copy generation settings with Analyze → Use In, and back up your setup.
- **[Keep jobs running in the background](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/background.html)** with live previews and Android progress notifications. Enable Background Mode for screen-off use.
- **Choose Simple or Advanced Control.** Manage ADetailer, ControlNet, and Forge Couple by model family. Install the optional [Bojro Dev Power](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest) Windows companion with `BojroDevPower-v7-Setup.exe` to control Forge, ComfyUI and LM Studio. [Set the Wake port](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/dev-power.html) under **Config → Connection**.

## Magic Prompt and PromptMaster v3

Choose **Local**, **API** or **External** independently for Prompt and Describe. Set up OpenAI, Gemini, Claude, OpenRouter or a compatible HTTPS service in **CFG → Advanced Control → Connection → Magic Prompt · LLM API**. External lets you copy instructions into a chat and paste the result back without a key. Magic Prompt works without Resolver Bridge.

**[Bojro PromptMaster v3](https://huggingface.co/bojrodev/BojroPromptMaster_uncensored_v3-8B)** is an optional 8B text model based on Dolphin 3.0 Llama 3.1. It expands ideas into prompts for SDXL/Pony, Flux.1, and Z-Image Turbo.

Load a GGUF in LM Studio or Ollama, set the LLM port in **Config → Connection**, then open **Magic Prompt → Settings → Link** and select the model. **Describe** uses a separate vision model. Enable **Unload before images** to free VRAM for image generation. [Magic Prompt guide](https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/magic-prompt.html)

## Development

Run `npm install`, `npx cap sync`, then `npx cap open android`.
