import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { answerQuestion, currentQuestion, subscribeQuestion } from "./confirm";

/** Das Element im oberen Browser-Layer bietet denselben Nothalt wie die Bedienoberfläche. */
export function ActionDialog({ available, connection, emergencyStop }: { available: boolean; connection?: string; emergencyStop?: ReactNode }) {
  const question = useSyncExternalStore(subscribeQuestion, currentQuestion, currentQuestion);
  useEffect(() => {
    if (!question) return;
    const cancel = () => answerQuestion(question);
    window.addEventListener("hashchange", cancel);
    return () => window.removeEventListener("hashchange", cancel);
  }, [question]);
  useEffect(() => () => {
    const active = currentQuestion();
    if (active) answerQuestion(active);
  }, []);
  if (!question) return null;
  return <QuestionDialog key={question.id} question={question} available={available} connection={connection} emergencyStop={emergencyStop} />;
}

function QuestionDialog({ question, available, connection, emergencyStop }: {
  question: NonNullable<ReturnType<typeof currentQuestion>>;
  available: boolean;
  connection?: string;
  emergencyStop?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [password, setPassword] = useState("");
  const openedOn = useRef(connection);
  const canAnswer = available && connection === openedOn.current;
  useLayoutEffect(() => { if (!canAnswer) answerQuestion(question); }, [canAnswer, question]);
  useLayoutEffect(() => {
    const dialog = ref.current;
    // Ein neuer Dialog kann das Gleis erst nach einer ausdrücklichen Bestätigung ändern.
    dialog?.showModal();
    cancel.current?.focus();
    return () => {
      dialog?.close();
      requestAnimationFrame(() => { if (!document.querySelector("dialog[open]")) question.opener?.focus(); });
    };
  }, [question]);
  return (
    <dialog ref={ref} className="action-dialog" aria-labelledby="action-heading" aria-describedby="action-message"
      onCancel={(event) => { event.preventDefault(); answerQuestion(question); }}>
      <form className="dialog-content" onSubmit={(event) => {
        event.preventDefault();
        if (canAnswer && (!question.password || password)) answerQuestion(question, question.password ? password : true);
      }}>
        <h2 id="action-heading">{question.password ? "Passwort setzen" : "Aktion bestätigen"}</h2>
        <p id="action-message" className="action-message">{question.message}</p>
        {question.password && <label>Neues Passwort <input type="password" autoComplete="new-password" value={password}
          onChange={(event) => setPassword(event.target.value)} required /></label>}
        <div className="row">
          <button ref={cancel} type="button" onClick={() => answerQuestion(question)}>Abbrechen</button>
          <button type="submit" className="active" disabled={!canAnswer || (question.password && !password)}>{question.password ? "Speichern" : "Bestätigen"}</button>
        </div>
      </form>
      {emergencyStop && <div className="dialog-safety">{emergencyStop}</div>}
    </dialog>
  );
}
