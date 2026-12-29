"""Writes src/engine/fonts/data.ts: the letter tables that PDF files rely on.

    pip install reportlab pdfminer.six
    python3 scripts/make-data.py

The tables are Adobe's published encodings, glyph names and widths of the 14
standard fonts, taken from the reportlab and pdfminer.six packages.
"""
from pathlib import Path

from pdfminer.glyphlist import glyphname2unicode
from pdfminer.pdffont import CFFFont
from reportlab.pdfbase import _fontdata as fd

OUT = Path(__file__).resolve().parent.parent / "src/engine/fonts/data.ts"


def encoding(names):
    """Names for codes 32-255, '-' where nothing is defined."""
    return " ".join((n or "-") for n in list(names)[32:256])


def widths(font):
    return " ".join(f"{g}:{w}" for g, w in sorted(fd.widthsByFontGlyph[font].items()) if g != ".notdef")


glyphs = " ".join(f"{n}:{'_'.join(format(ord(c), 'x') for c in u)}" for n, u in sorted(glyphname2unicode.items()))
enc = fd.encodings
text = f"""// Made by scripts/make-data.py. Adobe's published letter tables; do not edit by hand.
/* eslint-disable */

/** Glyph names for codes 32-255 of each standard encoding. */
export const ENCODINGS = {{
  Standard: '{encoding(enc["StandardEncoding"])}',
  WinAnsi: '{encoding(enc["WinAnsiEncoding"])}',
  MacRoman: '{encoding(enc["MacRomanEncoding"])}',
  MacExpert: '{encoding(enc["MacExpertEncoding"])}',
  Symbol: '{encoding(enc["SymbolEncoding"])}',
  ZapfDingbats: '{encoding(enc["ZapfDingbatsEncoding"])}',
}};

/** Letter widths of the standard fonts, in thousandths of the font size. */
export const WIDTHS = {{
{chr(10).join(f"  '{f}': '{widths(f)}'," for f in ["Helvetica", "Helvetica-Bold", "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic", "Symbol", "ZapfDingbats"])}
}};

/** The 391 names every CFF font may use without spelling them out. */
export const CFF_NAMES = '{" ".join(CFFFont.STANDARD_STRINGS)}';

/** Adobe Glyph List: the characters each glyph name stands for. */
export const GLYPHS = '{glyphs}';
"""
OUT.write_text(text)
print(OUT, len(text), "characters,", len(glyphname2unicode), "glyph names")
