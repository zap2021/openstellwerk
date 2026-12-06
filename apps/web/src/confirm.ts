type Answer = true | string | undefined;

interface Question {
  id: number;
  message: string;
  password: boolean;
  opener: HTMLElement | null;
  resolve: (answer: Answer) => void;
}

let pending: Question | null = null;
let nextId = 0;
const listeners = new Set<() => void>();

export function subscribeQuestion(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const currentQuestion = () => pending;

export function answerQuestion(question: Question, answer?: Answer) {
  if (pending !== question) return;
  pending = null;
  listeners.forEach((notify) => notify());
  question.resolve(answer);
}

function ask(message: string, password: boolean): Promise<Answer> {
  if (pending) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const opener = document.activeElement;
    pending = { id: ++nextId, message, password, opener: opener instanceof HTMLElement ? opener : null, resolve };
    listeners.forEach((notify) => notify());
  });
}

/** Bestätigungen in der Anwendung lassen den Anlagen-Nothalt erreichbar. */
export async function sure(message: string): Promise<boolean> {
  return await ask(message, false) === true;
}

export async function ifSure<T>(message: string, action: () => T): Promise<T | undefined> {
  if (await sure(message)) return action();
}

export async function askPassword(message: string): Promise<string | undefined> {
  const answer = await ask(message, true);
  return typeof answer === "string" ? answer : undefined;
}
