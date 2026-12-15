# Demo

`../demo.gif` (in the README) is rendered from `demo.src.html`, a 28.5-second HTML animation on one timeline. Opening the built page in a browser plays it in a loop; `#t=12.5` shows a single moment.

Rendering needs Google Chrome and ffmpeg. The titles use Satoshi ([Fontshare](https://www.fontshare.com/fonts/satoshi)), which may not be redistributed. Download it and put `Satoshi-Variable.ttf` in this folder; it is ignored by git.

```sh
cd assets/demo
node build.mjs                          # demo.src.html + the animated logo -> demo.html
node render.mjs demo.html frames 30 2   # every frame at 30 fps, at 2x
ffmpeg -framerate 30 -i frames/f%05d.png -vf "scale=1920:1080:flags=lanczos" \
  -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart clowder-demo.mp4
ffmpeg -framerate 30 -i frames/f%05d.png -vf "fps=15,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  -loop 0 ../demo.gif
```

`node render.mjs demo.html stills 3.8,12.6,19.6` renders single moments instead, for checking a change.
