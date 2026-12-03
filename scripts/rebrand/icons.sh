#!/usr/bin/env bash
# Swaps the T3 mark for T4 (white tile, black glyph) in vector sources and regenerates raster icons.
# Idempotent; needs ImageMagick 7 (`magick`). Run from the repository root.
set -euo pipefail

T='M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509Z'
FOUR='M89 37H102V70H109.9V80.5H102V93H89V80.5H66V70L89 37ZM89 56.4L79.5 70H89V56.4Z'
FOUR_COMMA='M89,37H102V70H109.9V80.5H102V93H89V80.5H66V70L89,37ZM89,56.4L79.5,70H89V56.4Z'

# 1. Vector sources: replace the "3" glyph path with the "4" glyph path.
git grep -lIE 'M86\.7253[ ,]93\.96C' -- . ':!.repos/**' ':!apps/marketing/**' | while read -r f; do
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

echo "Icons regenerated."
