import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { X } from "lucide-react";
import { errorText } from "../rpc/errors";

interface NoticesValue {
  notices: string[];
  notify: (text: string) => void;
  // Show the text of an error, unless the user already knows about it
  report: (e: unknown) => void;
  dismiss: (text: string) => void;
}

const NoticesContext = createContext<NoticesValue>({
  notices: [],
  notify: console.warn,
  report: console.error,
  dismiss: () => {},
});

export const useNotices = () => useContext(NoticesContext);

export const NoticesProvider = ({ children }: PropsWithChildren) => {
  const [notices, setNotices] = useState<string[]>([]);

  const notify = useCallback((text: string) => {
    // Show a text once, since one cause often fails several requests
    setNotices((old) => (old.includes(text) ? old : [...old, text]));
  }, []);

  const report = useCallback(
    (e: unknown) => {
      console.error(e);

      const text = errorText(e);
      if (text) {
        notify(text);
      }
    },
    [notify]
  );

  const dismiss = useCallback((text: string) => {
    setNotices((old) => old.filter((n) => n !== text));
  }, []);

  const value = useMemo(
    () => ({ notices, notify, report, dismiss }),
    [notices, notify, report, dismiss]
  );

  return (
    <NoticesContext.Provider value={value}>{children}</NoticesContext.Provider>
  );
};

export const NoticeList = ({ className = "" }: { className?: string }) => {
  const { notices, dismiss } = useNotices();

  return (
    <ul role="alert" className={`flex flex-col gap-2 ${className}`}>
      {notices.map((text) => (
        <li
          key={text}
          className="flex items-start gap-2 rounded p-2 bg-base-200 text-base-content border border-solid border-accent"
        >
          <span className="flex-1">{text}</span>
          <button
            type="button"
            aria-label="Dismiss"
            className="p-1 rounded hover:bg-base-300"
            onClick={() => dismiss(text)}
          >
            <X className="size-4" />
          </button>
        </li>
      ))}
    </ul>
  );
};
