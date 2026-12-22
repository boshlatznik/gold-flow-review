// pdf.js worker (no types in the package): loaded in-process so the server bundle (Vercel) needs no worker file
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
