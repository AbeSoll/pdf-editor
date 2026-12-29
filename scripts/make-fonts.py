"""Cuts the free fonts down to the letters people type and puts them into assets/fonts.

Needs: pip install fonttools, and the npm packages @expo-google-fonts/{arimo,tinos,cousine,carlito,
caladea,caveat,great-vibes,homemade-apple,noto-sans-symbols,noto-sans-symbols-2} unpacked in one folder.
Use: python3 scripts/make-fonts.py <that folder>
"""
import glob
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

source = sys.argv[1]
target = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets', 'fonts')

LETTERS = [(0x20, 0x7E), (0xA0, 0x24F), (0x259, 0x259), (0x2B0, 0x2FF), (0x300, 0x36F), (0x370, 0x3FF), (0x400, 0x4FF),
           (0x1E00, 0x1EFF), (0x2000, 0x209F), (0x20A0, 0x20CF), (0x2100, 0x218F), (0x2190, 0x21FF), (0x2200, 0x22FF),
           (0x2500, 0x25FF), (0xFB01, 0xFB02)]
HAND = [(0x20, 0x7E), (0xA0, 0x17F), (0x2010, 0x2026), (0x20AC, 0x20AC)]
SIGNS = [(0x20, 0x20), (0x2190, 0x21FF), (0x2300, 0x23FF), (0x2460, 0x24FF), (0x2500, 0x27BF), (0x2900, 0x297F), (0x2B00, 0x2BFF), (0x1F100, 0x1F1FF), (0x1F5F8, 0x1F5FF)]
FOUR = {'Regular': '400Regular', 'Bold': '700Bold', 'Italic': '400Regular_Italic', 'BoldItalic': '700Bold_Italic'}

# "Carlito" is a reserved name: a changed copy has to be called something else.
RENAME = {'Carlito': 'Edit Humanist'}

jobs = []
for family, package in {'Arimo': 'arimo', 'Tinos': 'tinos', 'Cousine': 'cousine', 'Carlito': 'carlito', 'Caladea': 'caladea'}.items():
    jobs += [(package, folder, f'{family}-{style}', LETTERS) for style, folder in FOUR.items()]
jobs += [('caveat', '400Regular', 'Caveat-Regular', HAND), ('great-vibes', '400Regular', 'GreatVibes-Regular', HAND),
         ('homemade-apple', '400Regular', 'HomemadeApple-Regular', HAND),
         ('noto-sans-symbols', '400Regular', 'NotoSansSymbols-Regular', SIGNS), ('noto-sans-symbols-2', '400Regular', 'NotoSansSymbols2-Regular', SIGNS)]

os.makedirs(target, exist_ok=True)
for package, folder, name, ranges in jobs:
    file = glob.glob(os.path.join(source, package, 'package', folder, '*.ttf'))[0]
    font = TTFont(file)
    o = subset.Options()
    o.hinting = False
    o.layout_features = []
    o.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    o.notdef_outline = True
    o.glyph_names = False
    o.drop_tables += ['GSUB', 'GPOS', 'GDEF', 'DSIG', 'STAT', 'gasp', 'kern', 'meta', 'LTSH', 'VDMX', 'hdmx', 'FFTM']
    s = subset.Subsetter(o)
    s.populate(unicodes=[c for a, b in ranges for c in range(a, b + 1)])
    s.subset(font)
    family, style = name.split('-')
    if family in RENAME:
        new = RENAME[family]
        for i, text in {1: new, 2: style, 3: f'{new} {style}', 4: f'{new} {style}', 6: f'{new.replace(" ", "")}-{style}'}.items():
            font['name'].setName(text, i, 3, 1, 0x409)
            font['name'].removeNames(nameID=i, platformID=1)
        name = f'{new.replace(" ", "")}-{style}'
    out = os.path.join(target, name + '.ttf')
    font.save(out)
    print(name, len(font.getGlyphOrder()), 'glyphs', os.path.getsize(out) // 1024, 'KB')
