#!/usr/bin/env python3
"""Generate Report engine — round 1.

Reads a JSON "report spec" on stdin, produces a .pptx on stdout.

The spec's content and selection logic (who's named where, which numbers
appear) is computed entirely in Node (backend/src/services/reportNarrative.js),
reusing the exact same formulas as the Analytics tab. This script's only job
is turning that already-decided JSON into slides, using report_helpers.py
(the same template-matched helper module used to hand-build the approved
v11 deck).

Base template: report_template.pptx is the user-approved final deck itself.
Part 1, Part 2, the Part 3 divider and the thesis slide (indices 0-8) are
kept byte-identical; the data-driven Part 3 slides (originally indices 9-23)
are stripped out and replaced with freshly generated slides built from the
spec. Round 1 covers 4 of those ~15 slide types (see reportNarrative.js for
which); the rest fall back to a labeled "not yet available in Generate
Report" placeholder rather than silently disappearing, so a partial report
is honest about what it is.
"""
import sys
import json
import io
from pptx import Presentation
from pptx.util import Emu, Pt
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.oxml.ns import qn

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from report_helpers import (
    new_slide, set_title, subtitle, add_text, rect, callout, stat_card,
    add_table, line_chart, heatmap,
    NAVY, GRAY_TEXT, BODY_BLACK, WHITE, GREEN_LINE, RED, ORANGE,
    MARGIN_L, CONTENT_W, TITLE_FONT, BODY_FONT,
)

TEMPLATE_PATH = __file__.rsplit("/", 1)[0] + "/report_template.pptx"

# Slides 0-8 (title through the Part 3 thesis slide) are kept as-is.
# Slides 9-23 were the old hand-built Part 3 data slides — stripped out and
# replaced by whatever the spec provides for round 1.
STATIC_PREFIX_COUNT = 9
OLD_DATA_SLIDE_COUNT = 15


def _remove_slide(prs, index):
    xml_slides = prs.slides._sldIdLst
    slides = list(xml_slides)
    sld_id = slides[index]
    r_id = sld_id.get(qn("r:id"))
    prs.part.drop_rel(r_id)
    xml_slides.remove(sld_id)


def _move_slide(prs, old_index, new_index):
    xml_slides = prs.slides._sldIdLst
    slides = list(xml_slides)
    xml_slides.remove(slides[old_index])
    xml_slides.insert(new_index, slides[old_index])


def render_not_available(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry.get("title", "Not Yet Available"))
    subtitle(s, entry.get("subtitle", ""))
    add_text(
        s, "This slide type isn't generated automatically yet — "
           "see the manually-built deck for this view.",
        MARGIN_L, Emu(2800000), CONTENT_W, Emu(600000),
        size=13, color=GRAY_TEXT, align=PP_ALIGN.CENTER,
    )
    return s


def render_hall_of_recognition(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    cards = entry["cards"]  # [{label, value, sub, color}]
    n = len(cards)
    card_w = int(CONTENT_W / n) - Emu(20000)
    top = Emu(1550000)
    height = Emu(1150000)  # tall enough for a 2-line tied-name value (ties are common here)
    for i, c in enumerate(cards):
        left = MARGIN_L + (card_w + Emu(20000)) * i
        rect(s, left, top, card_w, height, fill=None, line=None)
        rect(s, left, top, card_w, Emu(30000), fill=_color(c.get("color", "#002060")))
        add_text(s, c["label"], left + Emu(120000), top + Emu(100000), card_w - Emu(240000), Emu(260000),
                 size=10, color=NAVY, bold=True)
        value_size = 12 if len(c["value"]) > 20 else 15
        add_text(s, c["value"], left + Emu(120000), top + Emu(340000), card_w - Emu(240000), Emu(560000),
                 size=value_size, color=NAVY, bold=True, font=TITLE_FONT)
        add_text(s, c.get("sub", ""), left + Emu(120000), top + Emu(900000), card_w - Emu(240000), Emu(200000),
                 size=9, color=GRAY_TEXT)
    add_text(s, entry.get("table_heading", ""), MARGIN_L, Emu(2850000), CONTENT_W, Emu(240000),
             size=10.5, color=ORANGE, bold=True)
    left_rows = entry["table_left"]
    right_rows = entry["table_right"]
    headers = entry["table_headers"]
    half_w = int((CONTENT_W - Emu(200000)) / 2)
    col_w = [int(half_w * w) for w in (0.1, 0.32, 0.28, 0.16, 0.14)]
    add_table(s, MARGIN_L, Emu(3150000), col_w, Emu(280000), headers, left_rows, font_size=9.5)
    add_table(s, MARGIN_L + half_w + Emu(200000), Emu(3150000), col_w, Emu(280000), headers, right_rows, font_size=9.5)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5650000), height=Emu(900000))
    return s


def render_recovery_after_dip(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    add_text(s, entry.get("basis", ""), MARGIN_L, Emu(1500000), CONTENT_W, Emu(300000),
             size=10, color=GRAY_TEXT)
    charts = entry["charts"]  # [{label, categories, values}], up to 2
    chart_w = int((CONTENT_W - Emu(300000)) / len(charts))
    for i, c in enumerate(charts):
        left = MARGIN_L + (chart_w + Emu(300000)) * i
        line_chart(s, left, Emu(1950000), chart_w, Emu(3000000), c["categories"],
                   {c["label"]: c["values"]}, colors=[GREEN_LINE], data_labels=True, label_size=7)
        add_text(s, c["caption"], left, Emu(4950000), chart_w, Emu(260000),
                 size=9.5, color=GRAY_TEXT, align=PP_ALIGN.CENTER)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5300000), height=Emu(900000))
    return s


def render_field_heatmap(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    heatmap(
        s, MARGIN_L, Emu(1650000), CONTENT_W,
        entry["row_labels"], entry["col_labels"], entry["matrix"],
        entry["vmin"], entry["vmax"],
        row_avgs=entry.get("row_avgs"), col_avgs=entry.get("col_avgs"),
        max_cell=tuple(entry["max_cell"]) if entry.get("max_cell") else None,
    )
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5700000), height=Emu(850000))
    return s


def render_most_positive_critical(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    add_text(s, "MOST POSITIVE", MARGIN_L, Emu(1550000), CONTENT_W, Emu(240000),
             size=11, color=GREEN_LINE, bold=True)
    headers = entry["table_headers"]
    col_w = [int(CONTENT_W * w) for w in (0.18, 0.1, 0.1, 0.28, 0.34)]
    add_table(s, MARGIN_L, Emu(1850000), col_w, Emu(280000), headers, entry["most_positive"], font_size=9)
    pos_h = Emu(280000) * (len(entry["most_positive"]) + 1)
    crit_top = Emu(1850000) + pos_h + Emu(350000)
    add_text(s, "MOST CRITICAL", MARGIN_L, crit_top - Emu(300000), CONTENT_W, Emu(240000),
             size=11, color=RED, bold=True)
    add_table(s, MARGIN_L, crit_top, col_w, Emu(280000), headers, entry["most_critical"], font_size=9)
    crit_h = Emu(280000) * (len(entry["most_critical"]) + 1)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=crit_top + crit_h + Emu(250000), height=Emu(750000))
    return s


RENDERERS = {
    "hall_of_recognition": render_hall_of_recognition,
    "recovery_after_dip": render_recovery_after_dip,
    "field_heatmap": render_field_heatmap,
    "most_positive_critical": render_most_positive_critical,
}


def _color(hexstr):
    from pptx.dml.color import RGBColor
    hexstr = hexstr.lstrip("#")
    return RGBColor(int(hexstr[0:2], 16), int(hexstr[2:4], 16), int(hexstr[4:6], 16))


def main():
    spec = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    prs = Presentation(TEMPLATE_PATH)

    for idx in range(STATIC_PREFIX_COUNT + OLD_DATA_SLIDE_COUNT - 1, STATIC_PREFIX_COUNT - 1, -1):
        _remove_slide(prs, idx)

    for entry in spec["slides"]:
        renderer = RENDERERS.get(entry["type"], render_not_available)
        renderer(prs, entry)

    total = len(prs.slides)
    _move_slide(prs, STATIC_PREFIX_COUNT, total - 1)

    buf = io.BytesIO()
    prs.save(buf)
    sys.stdout.buffer.write(buf.getvalue())


if __name__ == "__main__":
    main()
