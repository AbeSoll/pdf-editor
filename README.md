# PDF editor

Change any PDF right in your browser. Click on words and type, move pictures, fill in forms, sign, sort the pages, and save.
Your files never leave your device: nothing is uploaded.

## How to use it

1. **Open your PDF.** Press **Open PDF** and pick the file, or drag it into the window.
2. **Change something.** Click any words and type. Everything below makes room by itself.
3. **Save.** Press **Save PDF**. You get a new copy, and your original file stays as it was.

A practice page opens by itself, so you can try everything first.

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

## Use it without internet

Build it once (see below). You then have one file, `dist/PDF-editor.html`. Double-click it and it works, also without internet.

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
| `npm run dev` | Starts the editor at http://127.0.0.1:5173 while you work on it |
| `npm test` | Runs the automatic tests |
| `npm run build` | Checks the types and builds `dist/`: a folder for any web server, and `PDF-editor.html`, which has everything in one file |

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

The fonts and program parts made by others, and their licences, are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
