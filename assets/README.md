# Assets

| File | |
| --- | --- |
| `logo.svg`, `logo-dark.svg` | Logo for light and dark backgrounds. |
| `logo-animated.svg`, `logo-animated-dark.svg` | The same, animated in CSS: the front cat blinks and the two others hide behind it, every 8 s. Still when reduced motion is on. The README picks one by color scheme. |
| `demo.gif` | The 30-second demo in the README, rendered from `demo/` (see its README). |
| `icon.png` | App icon, 1024 px, macOS style (margin and shadow). |
| `social.png` | GitHub social preview, 1280×640. Set it in the repo's Settings → Social preview. |
| `clowder.icon` | Source of the icon, an Icon Composer document. |

The hub serves its own copies from `src/ui/`: `logo.svg` (one file that follows the color scheme, and plays the animation once) and `favicon.png` (128 px).

The wordmark is Satoshi Bold by Indian Type Foundry ([Fontshare](https://www.fontshare.com/fonts/satoshi), ITF Free Font License), converted to outlines. The font itself is not in the repo.

The icon is rendered by Apple's `ictool`, which comes with Xcode:

```sh
ictool assets/clowder.icon --export-image --output-file icon.png \
  --platform macOS --rendition Default --width 1024 --height 1024 --scale 1
```

`--rendition` also takes `Dark`, `ClearLight`, `ClearDark`, `TintedLight` and `TintedDark`. `ictool` sits inside Xcode at `Contents/Applications/Icon Composer.app/Contents/Executables/`. `icon.png` adds the macOS margin and shadow to that render.
