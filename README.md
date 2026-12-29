# PDF editor

A program for your laptop that changes any PDF. Click on words and type, move pictures, fill in forms, sign, sort the pages, and save.
Your files never leave your laptop: nothing is uploaded, and it works without internet.

![The editor with a page open. A paragraph is being changed.](docs/editor.png)

- [Install it](#install-it): [Windows](#windows), [Mac](#mac), [Linux](#linux)
- [Open and save your PDFs](#open-and-save-your-pdfs)
- [How to use it](#how-to-use-it)
- [Update it or take it off](#update-it-or-take-it-off)
- [If something does not work](#if-something-does-not-work)

## Install it

You copy one line, paste it, and press Enter. It takes one or two minutes, it is free, and you do it only once.

### Windows

You need Windows 10 or 11.

1. Press the **Windows key** on your keyboard, type `powershell`, and press **Enter**. A dark window opens.
2. Copy this line. The small button at its right end does that for you.

   ```powershell
   irm https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.ps1 | iex
   ```

3. Click into the dark window, press **Ctrl + V** to paste the line, and press **Enter**.
4. Wait until it says **Done**. PDF editor opens by itself, and you can close the dark window.

From now on, start it with the **PDF editor** icon on your desktop, or from the start menu.

### Mac

You need macOS 13 or newer.

1. Press **Cmd + Space**, type `terminal`, and press **Enter**. A small window opens.
2. Copy this line. The small button at its right end does that for you.

   ```bash
   curl -fsSL https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.sh | sh
   ```

3. Click into the small window, press **Cmd + V** to paste the line, and press **Enter**. If your Mac asks whether you really want to paste it, say yes.
4. Wait until it says **Done**. PDF editor opens by itself, and you can close the small window.

From now on, start it with **PDF editor** in your **Applications** folder.

### Linux

1. Open the terminal. On many laptops that is **Ctrl + Alt + T**.
2. Copy this line, paste it with **Ctrl + Shift + V**, and press **Enter**. Some kinds of Linux ask for your password once.

   ```bash
   curl -fsSL https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.sh | sh
   ```

3. Wait until it says **Done**. From now on, **PDF editor** is in your list of programs.

### What does this line do?

It gets a short script from this page and runs it. You can read it first: [for Windows](install.ps1), [for Mac and Linux](install.sh).
The script gets two things: the editor from this page, and [Electron](https://www.electronjs.org), the window it runs in, from the people who make it. It checks that everything arrived undamaged and puts it in its own folder. That needs about 350 MB of space. You do not have to be an administrator.

## Open and save your PDFs

**Open:** press **Open PDF**, or drag a file into the window. You can also right-click a PDF in its folder, press **Open with**, and pick **PDF editor**.

**Save:** press **Save PDF**. The first time, you choose where the changed file goes, and your original stays as it was. For example, `Letter.pdf` becomes `Letter (edited).pdf`. After that, **Save PDF** writes to the changed file again.

**Always open PDFs with it:**

- Windows: right-click a PDF, press **Open with**, then **Choose another app**, pick **PDF editor**, and press **Always**.
- Mac: click a PDF once and press **Cmd + I**. Under **Open with**, pick **PDF editor**, then press **Change All**.

## How to use it

A practice page opens by itself, so you can try everything first. It works like this:

1. **Click any words and type.** Everything below makes room by itself.
2. **Press Done** when you like it, or **Undo** when you do not.
3. **Press Save PDF.**

| I want to… | Do this |
| --- | --- |
| Change words | Click them and type. Font, size and colour are in the bar at the top. |
| Write a longer text | Just keep typing. Words, pictures, tables and boxes below move down by themselves. If the page gets full, its last part goes onto a new page. |
| Keep everything else where it is | While you type, press the button with the arrow pointing down (**Things below move down by themselves**) to switch that off. |
| Add new text | Press **Add text**, then click where it should go. |
| Move or resize a picture or shape | Click it, then drag it or pull a corner. |
| Swap a picture | Click it, then press **Replace**. |
| Fill in a form | Click a light blue box and type. Press Tab for the next one. |
| Sign | Press **Sign**. Draw your name, type it, or use a photo of your signature. |
| Find words, or change them everywhere | Press **Find**. |
| Move, turn, copy, delete or add pages | Press **Page 1 of …** at the bottom. |
| Highlight or draw | Press **Highlight**, **Draw** or **Shapes**. |
| Remove something for good | Press **Erase** and drag a box around it. It is taken out of the file, not just covered. |
| Go back | Press **Undo**, as often as you like. |

## Update it or take it off

**Update:** close PDF editor and paste the same line again. You always get the newest version.

**Take it off.** Your PDF files stay where they are.

- Windows: open **Settings**, then **Apps**, then **Installed apps**. Find **PDF editor** and press **Uninstall**.
- Mac: drag **PDF editor** from your Applications folder to the Trash.
- Linux: paste this line into the terminal.

  ```bash
  curl -fsSL https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.sh | sh -s -- --remove
  ```

## If something does not work

| What you see | What helps |
| --- | --- |
| Windows says `'irm' is not recognized` | That window is not PowerShell. Close it, press the **Windows key**, type `powershell`, and press **Enter**. |
| “The download did not work” | Check your internet connection and paste the same line again. Some offices block downloads from GitHub. Try it at home, or ask the people who look after your computer. |
| “PDF editor is open” | Save your work and close PDF editor. On Windows, press Enter then. On a Mac or Linux, paste the line again. |
| Windows or your virus scanner asks whether it may start | It does not know this program yet, because a paid signature is missing. If you trust this page, allow it. |
| “PDF editor needs macOS 13 or newer” | Your Mac is too old for it, or it needs an update: **System Settings**, **General**, **Software Update**. |
| Linux says `curl: not found` | Use this line: `wget -qO- https://raw.githubusercontent.com/AbeSoll/pdf-editor/main/install.sh \| sh` |

## What it cannot do

- **Unusual pages** may need a little help. A PDF does not say which things belong together, so the editor works it out from how the page looks. If something moved that should have stayed, drag it back, or press **Undo** and switch the moving off.
- **Shorter text** leaves a gap: things below go down for longer text, but they do not come up again on their own. Drag a box around them, then drag them up together.
- **Scanned pages** are photos of paper, so their words are part of the photo. You can erase them and write new ones on top, but you cannot click into them and type.
- **Arabic and Hebrew** letters cannot be typed yet. Words that are already there stay as they are.
- **Notes and links** that are already in a file are kept, but you cannot change them yet.
- **Digital signatures** are no longer valid once a file is changed. That is their purpose. The editor tells you when a file has one.
- **Files with a password** can be opened with that password, but the saved copy has no password. The editor tells you.
- **Very old Adobe forms** ("XFA") only show correctly in Adobe Reader.

## For developers

You need [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
```

```bash
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the editor in your browser at http://127.0.0.1:5173 while you work on it |
| `npm test` | Runs the automatic tests |
| `npm run build` | Checks the types and builds `dist/`: a folder for any web server, and `PDF-editor.html`, which has everything in one file and also works with a double click, without installing |
| `npm run program` | Builds the same and puts together `program/`, the folder that the two installers copy |
| `npm run window` | Starts `program/` in its own window, without installing it |

The installers take `program/` from the branch `main`. So after a change, run `npm run program` and commit that folder too. For a new version, change the number in `package.json` first.

How it is put together:

- `src/engine` reads, changes and writes PDF files. It has no screen of its own and also runs in Node.js.
  - `core` – the file format. A document is never changed in place, so undo is just going back to the version before.
  - `content` – what is drawn on a page, and changing it without touching the rest.
  - `text` – finds lines and paragraphs in loose letters, and lays them out again after typing.
  - `fonts` – reads the fonts in a file, and adds a similar one when a letter is missing.
  - `forms`, `notes`, `pages.ts` – boxes to fill in, notes on the page, whole pages.
  - `render` – draws pages with [PDFium](https://pdfium.googlesource.com/pdfium/), the engine of Chrome.
- `src/worker` runs the engine in the background, so the screen never freezes.
- `src/app` is everything you see (React).
- `desktop` is the installed program around it: windows, opening and saving files, icons ([Electron](https://www.electronjs.org)). The page itself can not reach your files. It has to ask this part.
- `install.ps1` and `install.sh` are the installers.

The fonts and program parts made by others, and their licences, are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
