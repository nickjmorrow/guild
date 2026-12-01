// What the Guild browser's `click` refuses: the user submits applications himself.
const SUBMIT_WORDS = /\b(submit|send application)\b/i;
// "Apply" on a posting only opens the form; it's refused when the control would submit one.
const APPLY_WORD = /\bapply\b/i;

export function isSubmitControl(label: string, submitsForm: boolean) {
  return SUBMIT_WORDS.test(label) || (submitsForm && APPLY_WORD.test(label));
}
