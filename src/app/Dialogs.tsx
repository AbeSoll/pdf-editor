// The windows that open on top: password, unsaved changes, help, signature.
import { useEffect, useState, type ReactNode } from 'react';
import { desktop, version } from './desktop.ts';
import { programFile } from './files.ts';
import { addPassword, fileWaiting, get, openAnyway, save, set, tryPassword, unlock, useApp } from './store.ts';
import { SignDialog } from './SignDialog.tsx';
import { Modal } from './ui.tsx';

const close = (): void => set({ dialog: null });

export function Dialogs() {
  const d = useApp((s) => s.dialog);
  if (d === 'sign') return <SignDialog />;
  if (d === 'password') return <Password title="This PDF needs a password" text={<>“{fileWaiting()}” is protected. Type its password to open it.</>} button="Open" go={tryPassword} />;
  if (d === 'password-add') return <Password title="This PDF needs a password" text={<>“{fileWaiting()}” is protected. Type its password to add its pages.</>} button="Add pages" go={addPassword} />;
  if (d === 'legal') return <Legal />;
  if (d === 'unlock') return <Password title="Unlock this file" text="The maker of this file allows looking, but not changing. If you have the owner password, type it here." button="Unlock" go={unlock} />;
  if (d === 'replace-file') return <Unsaved />;
  if (d === 'help') return <Help />;
  return null;
}

function Password({ title, text, button, go }: { title: string; text: ReactNode; button: string; go: (p: string) => Promise<boolean> }) {
  const [value, setValue] = useState(''), [wrong, setWrong] = useState(false), [show, setShow] = useState(false), [wait, setWait] = useState(false);
  const send = async (): Promise<void> => { setWait(true); const ok = await go(value); setWait(false); if (!ok) setWrong(true); };
  return (
    <Modal title={title} onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <p>{text}</p>
        <label className="field"><span>Password</span><input id="password" type={show ? 'text' : 'password'} value={value} data-first autoComplete="off" aria-invalid={wrong} onChange={(e) => { setValue(e.target.value); setWrong(false); }} /></label>
        <label className="check"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /><span>Show the password</span></label>
        {wrong && <p className="wrong" role="alert">That password is not right. Check capital letters and try again.</p>}
        <footer><button type="button" className="btn wide" onClick={close}>Cancel</button><button type="submit" className="btn wide strong" disabled={!value || wait}>{button}</button></footer>
      </form>
    </Modal>
  );
}

function Unsaved() {
  return (
    <Modal title="Save your changes first?" onClose={close}>
      <p>“{get().name}” has changes that are not saved. If you open another file now, they are lost.</p>
      <footer>
        <button type="button" className="btn wide danger" onClick={() => void openAnyway()}>Open without saving</button>
        <button type="button" className="btn wide strong" data-first onClick={() => void save().then(() => { if (!get().doc?.changed) void openAnyway(); })}>Save, then open</button>
      </footer>
    </Modal>
  );
}

const HOW: [string, string][] = [
  ['Change words', 'Click the words and type. Press “Done” or click somewhere else when you are finished.'],
  ['Longer text', 'Just keep typing. Everything below moves down by itself. If the page gets full, its last part goes onto a new page.'],
  ['Nothing should move', 'While you type, press the button with the arrow pointing down. Then everything else stays where it is.'],
  ['Move text', 'Click the text, then drag its frame. Pull the bars at the sides to make it wider or narrower.'],
  ['Pictures and shapes', 'Click once to pick it up. Drag to move, pull a corner to resize, pull the round handle to turn it.'],
  ['Forms', 'Boxes that can be filled in are light blue. Click one and type. Press Tab to go to the next one.'],
  ['Find and replace', 'Press “Find”, type the words to look for and the new words, then press “Replace” or “Replace all”.'],
  ['Pages', 'Press “Page 1 of …” to see all pages. Drag them to change the order, or click one to turn, copy or delete it.'],
  ['Several things at once', 'Drag a box around them, or hold Shift and click each one.'],
  ['Small steps', 'Use the arrow keys to move something a tiny bit. Hold Shift for bigger steps.'],
  ['A mistake?', 'Press Undo as often as you like.'],
  ['Scanned pages', 'If a page is a photo of paper, its words are part of the photo. Use “Erase” to take them away and “Add text” to write new ones.'],
];
const FILES: [string, string][] = [
  ['Saving', 'The first time, you choose where the changed file goes. After that, “Save PDF” writes to the same file again. For another copy, type a new name at the top and save.'],
  ['Open with a right click', 'Right-click a PDF in its folder, press “Open with” and pick PDF editor.'],
];
const KEYS: [string, string][] = [['Undo, do it again', 'Ctrl Z, Ctrl Y'], ['Save', 'Ctrl S'], ...(desktop ? [['Save as a new file', 'Ctrl Shift S'] as [string, string]] : []), ['Find', 'Ctrl F'], ['Bold, italic, underline', 'Ctrl B, I, U'], ['Copy, cut, paste', 'Ctrl C, X, V'], ['Select everything', 'Ctrl A'], ['Zoom', 'Ctrl + and Ctrl −'], ['Leave the text', 'Esc']];

function Help() {
  return (
    <Modal title="How it works" onClose={close} className="help">
      <dl>{(desktop ? [...HOW, ...FILES] : HOW).map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      <h3>Handy keys</h3>
      <table><tbody>{KEYS.map(([a, b]) => <tr key={a}><th scope="row">{a}</th><td>{b}</td></tr>)}</tbody></table>
      <p className="quiet">Your files stay on this device. Nothing is sent anywhere.{desktop && version.now ? ` This is version ${version.now}.` : ''}</p>
      <footer><button type="button" className="btn wide" onClick={() => set({ dialog: 'legal' })}>Fonts and parts used</button></footer>
    </Modal>
  );
}

/** Who made the fonts and program parts in here, and the terms they come with. */
function Legal() {
  const [text, setText] = useState('');
  useEffect(() => { programFile('notices.txt').then((b) => setText(new TextDecoder().decode(b)), () => setText('This list could not be loaded.')); }, []);
  return <Modal title="Fonts and parts used" onClose={close} className="help"><pre className="legal" tabIndex={0}>{text || 'Loading…'}</pre></Modal>;
}
