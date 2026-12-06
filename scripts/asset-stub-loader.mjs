// Dev-only loader for the verify harnesses: image assets (logo.png)
// cannot be loaded by tsx/Node ESM, and no view needs the real
// pixels for a render-to-string check. Returns an empty URL string.
// Used only by scripts/verify-v45-*.ts via node:module register().
// Never bundled into the app (Vite handles assets in the build).
export async function resolve(specifier, context, nextResolve) {
  if (/\.(png|jpe?g|gif|svg|webp|ico|avif)$/i.test(specifier)) {
    return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (/\.(png|jpe?g|gif|svg|webp|ico|avif)$/i.test(url)) {
    return { format: 'module', source: 'export default "";', shortCircuit: true };
  }
  return nextLoad(url, context);
}
