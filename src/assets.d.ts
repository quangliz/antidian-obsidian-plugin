/** Images are bundled by esbuild as data URLs (see `loader` in esbuild.config.mjs). */
declare module '*.png' {
	const dataUrl: string;
	export default dataUrl;
}

/** Markdown is bundled as text. */
declare module '*.md' {
	const text: string;
	export default text;
}
