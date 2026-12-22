// Mounts the setup wizard's fields step on its own for the browser test (no route needed): window.__mountFieldsStep(centerIds)
import { createRoot } from "react-dom/client";
import { FieldsStep } from "../../src/components/setup/fields-step";

declare global {
  interface Window {
    __mountFieldsStep: (centerIds?: string[]) => void;
    __fieldsSaved: number | null;
    __fieldsBack: boolean;
  }
}

window.__fieldsSaved = null;
window.__fieldsBack = false;
window.__mountFieldsStep = (centerIds) => {
  document.getElementById("fields-step-root")?.remove();
  const el = document.createElement("div");
  el.id = "fields-step-root";
  el.style.cssText = "position:fixed;inset:0;z-index:100;background:white;padding:16px;overflow:auto";
  document.body.appendChild(el);
  createRoot(el).render(<FieldsStep centerIds={centerIds} plantId="x" lang="he" onSaved={(n) => (window.__fieldsSaved = n)} onBack={() => (window.__fieldsBack = true)} />);
};
