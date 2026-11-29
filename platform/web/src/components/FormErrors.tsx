import { useEffect, useRef } from 'react';

export interface Problem {
  id: string; // the input it belongs to
  message: string;
}

/** A focused summary of what stopped a form, linking each problem to its field. */
export function ErrorSummary({ title, problems, general }: { title: string; problems: Problem[]; general?: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = problems.length > 0 || !!general;
  const signature = JSON.stringify([general, problems]);
  useEffect(() => {
    if (shown) ref.current?.focus();
  }, [shown, signature]);
  if (!shown) return null;
  return (
    <div ref={ref} className="em-error-summary" role="alert" tabIndex={-1}>
      <p className="em-error-title">{title}</p>
      {general && <p>{general}</p>}
      {problems.length > 0 && (
        <ul>
          {problems.map((p) => (
            <li key={`${p.id}:${p.message}`}><a href={`#${p.id}`} onClick={(event) => {
              event.preventDefault();
              document.getElementById(p.id)?.focus();
            }}>{p.message}</a></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The message under a field; pair it with aria-describedby on the input. */
export function FieldMessage({ id, message }: { id: string; message?: string | null }) {
  if (!message) return null;
  return <p id={id} className="em-field-error">{message}</p>;
}

export function readFileText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}
