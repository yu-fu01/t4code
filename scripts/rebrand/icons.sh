#!/usr/bin/env bash
# Swaps the T3 mark for T4 (white tile, black glyph) in vector sources and regenerates raster icons.
# Idempotent; needs ImageMagick 7 (`magick`). Run from the repository root.
set -euo pipefail

T='M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509Z'
FOUR='M89 37H102V70H109.9V80.5H102V93H89V80.5H66V70L89 37ZM89 56.4L79.5 70H89V56.4Z'
FOUR_COMMA='M89,37H102V70H109.9V80.5H102V93H89V80.5H66V70L89,37ZM89,56.4L79.5,70H89V56.4Z'

# 1. Vector sources: replace the "3" glyph path with the "4" glyph path.
(git grep -lIE 'M86\.7253[ ,]93\.96C' -- . ':!.repos/**' ':!apps/marketing/**' || true) | while read -r f; do
  perl -0pi -e "s/M86\.7253 93\.96C[^Z]*Z/${FOUR}/g; s/M86\.7253,93\.96C[^Z]*Z/${FOUR_COMMA}/g" "$f"
done

# Production Icon Composer project: white fill, black glyph.
perl -pi -e 's/"solid": "display-p3:0\.00000,0\.00000,0\.00000,1\.00000"/"solid": "display-p3:1.00000,1.00000,1.00000,1.00000"/' assets/prod/app-icon.icon/icon.json
perl -pi -e 's/fill="white"/fill="black"/' assets/prod/app-icon.icon/Assets/text.svg
cat > assets/prod/logo.svg <<EOF
<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect x="1" y="1" width="126" height="126" rx="10" fill="white" stroke="#D4D4D4" stroke-width="2"/>
<path d="${T}${FOUR}" fill="black"/>
</svg>
EOF

# 2. Raster exports.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/square.svg" <<EOF
<svg width="128" height="128" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg">
<rect width="128" height="128" fill="white"/><path d="${T}${FOUR}" fill="black"/>
</svg>
EOF
glyph() {
  cat > "$tmp/glyph-$1.svg" <<EOF
<svg width="94.3691" height="56" viewBox="15.5309 37 94.3691 56" xmlns="http://www.w3.org/2000/svg">
<path d="${T}${FOUR}" fill="$1"/>
</svg>
EOF
}
glyph black
glyph white

png() { magick -background none -density 2400 "$1" -resize "$2x$2" -strip -define png:exclude-chunks=date,time "$3"; }
# Glyph scaled to width $2, centered on a $3x$3 canvas of color $4.
glyph_png() {
  magick -background none -density 2400 "$tmp/glyph-$1.svg" -resize "$2x" \
    -background "$4" -gravity center -extent "$3x$3" -strip -define png:exclude-chunks=date,time "$5"
}
ico() { magick -background none -density 2400 "$1" -define icon:auto-resize=256,128,64,48,32,24,16 "$2"; }

png assets/prod/logo.svg 1024 "$tmp/rounded-1024.png"
magick -size 1024x1024 xc:none \( "$tmp/rounded-1024.png" -resize 824x824 \) -gravity center -composite \
  -strip -define png:exclude-chunks=date,time "$tmp/macos-1024.png"

export_variant() { # dir prefix webprefix
  local dir="assets/$1" icon="$2" web="$3"
  png "$tmp/square.svg" 1024 "$dir/$icon-ios-1024.png"
  cp "$tmp/macos-1024.png" "$dir/$icon-macos-1024.png"
  cp "$tmp/rounded-1024.png" "$dir/$icon-universal-1024.png"
  png "$tmp/square.svg" 180 "$dir/$web-web-apple-touch-180.png"
  for s in 16 32; do png assets/prod/logo.svg "$s" "$dir/$web-web-favicon-${s}x${s}.png"; done
  for s in 192 512; do png assets/prod/logo.svg "$s" "$dir/$web-web-icon-${s}x${s}.png"; done
  ico assets/prod/logo.svg "$dir/$web-web-favicon.ico"
  ico assets/prod/logo.svg "$dir/$web-windows.ico"
}
export_variant prod black t3-black
export_variant dev blueprint blueprint
export_variant nightly nightly nightly

# The dev web exports double as the browser favicon and manifest icons.
cp assets/dev/blueprint-web-favicon.ico apps/web/public/favicon.ico
cp assets/dev/blueprint-web-favicon-16x16.png apps/web/public/favicon-16x16.png
cp assets/dev/blueprint-web-favicon-32x32.png apps/web/public/favicon-32x32.png
cp assets/dev/blueprint-web-apple-touch-180.png apps/web/public/apple-touch-icon.png
cp assets/dev/blueprint-web-icon-192x192.png apps/web/public/icon-192x192.png
cp assets/dev/blueprint-web-icon-512x512.png apps/web/public/icon-512x512.png

# Android: adaptive foreground on a white background, white silhouettes for system tinting.
m=apps/mobile/assets
glyph_png black 208 432 none "$m/android-icon-foreground.png"
glyph_png white 279 432 none "$m/android-icon-mark.png"
glyph_png white 64 96 none "$m/android-notification-icon.png"
for v in dev nightly; do
  magick -size 432x432 xc:white -strip -define png:exclude-chunks=date,time "$m/android-icon-background-$v.png"
done
for v in dev nightly prod; do glyph_png black 555 1152 white "$m/android-splash-icon-$v.png"; done
perl -pi -e 's/androidAdaptiveBackgroundColor: "#000000"/androidAdaptiveBackgroundColor: "#FFFFFF"/' apps/mobile/app.config.ts

# Mobile welcome illustration: 3D-extruded chrome-lavender T4 mark matching the orbital hero scene.
# Built via native ImageMagick gradients/compositing so it does not rely on SVG gradient support in MSVG.
if [[ -f "$m/welcome-motion/horizon.jpg" ]]; then
  cat > "$tmp/welcome-mask.svg" <<EOF
<svg width="840" height="648" viewBox="0 0 840 648" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(80, 116) scale(7.214) translate(-15.5309, -37)">
<path d="${T}${FOUR}" fill="#FFFFFF"/>
</g>
</svg>
EOF
  magick -background none "$tmp/welcome-mask.svg" -alpha extract "$tmp/welcome-mask.png"

  # Front face: vertical white -> lavender -> ice reflection + crisp white inner rim highlight.
  magick -size 1x1 \
    xc:'#FFFFFF' xc:'#FFFFFF' xc:'#FEFDFF' xc:'#FAF8FF' xc:'#F0ECFE' \
    xc:'#D9D6F5' xc:'#C4C3ED' xc:'#D6D6F5' xc:'#E7E8FD' xc:'#F2F2FF' \
    -append -filter Catrom -resize 840x408! \
    -background '#FFFFFF' -gravity south -extent 840x524 \
    -background '#F2F2FF' -gravity north -extent 840x648 \
    -gravity northwest \
    "$tmp/welcome-mask.png" -alpha off -compose CopyOpacity -composite \
    "$tmp/welcome-face-base.png"

  magick "$tmp/welcome-mask.png" \
    \( +clone -morphology Erode Disk:2.5 \) \
    -compose MinusSrc -composite -evaluate Multiply 0.75 \
    "$tmp/welcome-rim-alpha.png"
  magick -size 840x648 xc:'#FFFFFF' "$tmp/welcome-rim-alpha.png" -alpha off -compose CopyOpacity -composite \
    "$tmp/welcome-rim.png"
  magick "$tmp/welcome-face-base.png" "$tmp/welcome-rim.png" -compose Over -composite "$tmp/welcome-face.png"

  # 3D downward extrusion (+2px right, +14px down at 1x) with horizontal metallic violet sheen.
  cp "$tmp/welcome-mask.png" "$tmp/welcome-ext-mask.png"
  for step in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do
    dx=$(( (step * 4 + 7) / 14 ))
    dy=$(( step * 2 ))
    magick "$tmp/welcome-ext-mask.png" \
      \( "$tmp/welcome-mask.png" -background black -page "+${dx}+${dy}" -flatten \) \
      -compose Lighten -composite "$tmp/welcome-ext-mask.png"
  done
  magick -size 1x1 \
    xc:'#DDD6F8' xc:'#B8AFE5' xc:'#7C70BC' xc:'#584D8C' xc:'#8C7FD4' \
    xc:'#B2A3FB' xc:'#5B4E99' xc:'#6D60B4' xc:'#A89FF8' xc:'#53458F' xc:'#C8C3F6' \
    +append -filter Catrom -resize 840x648! \
    \( -size 840x648 gradient:'#FFFFFF-#D8D4EC' \) -compose Multiply -composite \
    "$tmp/welcome-ext-mask.png" -alpha off -compose CopyOpacity -composite \
    "$tmp/welcome-extrude.png"

  magick -size 840x648 xc:none \
    "$tmp/welcome-extrude.png" -compose Over -composite \
    "$tmp/welcome-face.png" -compose Over -composite \
    -filter Lanczos -resize 420x324! \
    -strip -define png:exclude-chunks=date,time "PNG32:$m/welcome-motion/mark.png"

  if [[ -d "$m/welcome-motion/light" ]]; then
    magick "$m/welcome-motion/mark.png" -colorspace Gray -colorspace sRGB -channel RGB -negate \
      +level-colors "#101014","#a3aec9" +channel \
      -strip -define png:exclude-chunks=date,time "PNG32:$m/welcome-motion/light/mark.png"

    # Match WelcomeIntro at frame zero, including the 32pt rise and the leading spark.
    for theme in light dark; do
      layers="$m/welcome-motion"
      background=black
      if [[ "$theme" = light ]]; then layers="$layers/light"; background=white; fi
      magick -size 1920x1140 "xc:$background" \
        \( "$layers/horizon.jpg" -alpha set -channel A -evaluate multiply 0.28 +channel \) -geometry +0+96 -composite \
        "$layers/mark.png" -geometry +750+342 -composite \
        \( "$layers/spark.png" -resize 269x92! -channel A -evaluate multiply 0.6 +channel \) -geometry +481+767 -composite \
        -depth 8 -strip -define png:exclude-chunks=date,time "$m/splash/welcome-$theme.png"
    done
  fi

  # Re-composite static welcome.jpg from the final-frame motion layers (640x380 * 3 = 1920x1140).
  # Matches packages/client-runtime/src/welcomeMotion.ts at ms = duration.
  magick "$m/welcome-motion/horizon.jpg" \
    "$m/welcome-motion/orbits.png" -geometry +0+0 -composite \
    \( "$m/welcome-motion/light.png" -resize 91x91 \) -geometry +537+441 -composite \
    \( "$m/welcome-motion/light.png" -resize 158x158 \) -geometry +1182+181 -composite \
    \( "$m/welcome-motion/light.png" -resize 137x137 \) -geometry +652+594 -composite \
    \( "$m/welcome-motion/light.png" -resize 134x134 \) -geometry +326+184 -composite \
    \( "$m/welcome-motion/light.png" -resize 82x82 \) -geometry +1434+664 -composite \
    \( "$m/welcome-motion/light.png" -resize 74x74 \) -geometry +1584+194 -composite \
    \( "$m/welcome-motion/light.png" -resize 98x98 \) -geometry +1293+513 -composite \
    "$m/welcome-motion/mark.png" -geometry +750+246 -composite \
    "$m/welcome-motion/spark.png" -geometry +939+626 -composite \
    -strip -quality 90 "$m/welcome.jpg"
fi

echo "Icons regenerated."
