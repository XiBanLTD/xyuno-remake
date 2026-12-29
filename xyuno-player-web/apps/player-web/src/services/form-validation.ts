import type { ObjectDirective } from 'vue';
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
let sequence = 0;
const problems = new WeakMap<Field, { node: HTMLElement; description: string | null }>();
const cleanup = new WeakMap<HTMLFormElement, () => void>();
function invalid(field: Field) {
  return field.willValidate && (!field.validity.valid || (field.required && typeof field.value === 'string' && !field.value.trim()));
}
function clear(field: Field) {
  const problem = problems.get(field);
  if (!problem) return;
  problem.node.remove(); field.removeAttribute('aria-invalid');
  if (problem.description === null) field.removeAttribute('aria-describedby');
  else field.setAttribute('aria-describedby', problem.description);
  problems.delete(field);
}
function mark(field: Field) {
  if (problems.has(field)) return;
  const copy = field.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
  copy?.querySelectorAll('input,textarea,select,small,[aria-hidden]').forEach(node => node.remove());
  const label = field.getAttribute('aria-label') || copy?.textContent?.replace(/\*/g, '').trim() || field.getAttribute('placeholder') || '此项';
  const node = document.createElement('small'); node.id = 'field-validation-' + ++sequence; node.className = 'field-error'; node.setAttribute('role','alert');
  node.textContent = field.validity.valueMissing || !field.value.trim() ? `请填写${label}。` : field.validationMessage;
  const description = field.getAttribute('aria-describedby');
  field.setAttribute('aria-invalid','true'); field.setAttribute('aria-describedby', [description,node.id].filter(Boolean).join(' '));
  field.insertAdjacentElement('afterend',node); problems.set(field,{node,description});
}
/** Shared submit validation: no server request before visible required fields pass. */
export const formValidation: ObjectDirective<HTMLFormElement> = {
  mounted(form) {
    form.noValidate = true;
    const fields = () => Array.from(form.elements).filter((el): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement);
    const submit = (event: Event) => {
      const missing = fields().filter(invalid);
      for (const field of fields()) if (!invalid(field)) clear(field);
      if (!missing.length) return;
      event.preventDefault(); event.stopImmediatePropagation();
      missing.forEach(mark);
      missing[0].focus({preventScroll:true}); missing[0].scrollIntoView({block:'center',behavior:'auto'});
    };
    const input = (event: Event) => { const field=event.target as Field; if(problems.has(field) && !invalid(field)) clear(field); };
    form.addEventListener('submit',submit,true); form.addEventListener('input',input); form.addEventListener('change',input);
    cleanup.set(form,()=>{form.removeEventListener('submit',submit,true);form.removeEventListener('input',input);form.removeEventListener('change',input);fields().forEach(clear);});
  },
  beforeUnmount(form) { cleanup.get(form)?.(); cleanup.delete(form); },
};
