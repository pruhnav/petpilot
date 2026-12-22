# liquid-glass (vendored)

`GlassMaterial` from [@samasante/liquid-glass](https://github.com/samasante/liquid-glass) 0.1.1, commit `4e7b769`, MIT.
The page has no build step, so this is a prebuilt CommonJS file that uses the page's own React.

To rebuild, clone that repo, create `react-shim.cjs` containing `module.exports = window.React;`, then run:

```bash
npx esbuild src/GlassMaterial.tsx --bundle --minify --format=cjs --jsx=transform --target=es2020 \
  --tsconfig-raw='{}' --alias:react=./react-shim.cjs --outfile=glass-material.js
```
