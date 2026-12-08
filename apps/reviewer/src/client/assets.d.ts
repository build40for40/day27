// Vite turns an imported image into its bundled URL.
declare module '*.png' {
  const src: string;
  export default src;
}
