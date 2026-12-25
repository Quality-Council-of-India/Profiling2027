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
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn
from pptx.opc.packuri import PackURI
from pptx.parts.presentation import PresentationPart


def _gap_safe_next_slide_partname(self):
    """Replacement for PresentationPart._next_slide_partname (python-pptx
    1.0.2), which has a real bug this script hits every time it runs.

    The stock implementation computes the next slide partname purely from
    `len(sldIdLst) + 1` -- the CURRENT NUMBER OF SLIDES, not the highest
    slideN.xml partname actually in use anywhere in the package. That's
    only safe as long as slides are purely appended. _remove_slide below
    deletes a contiguous block of old slide parts from the middle of the
    deck (originally slide10.xml..slide24.xml) while the closing "Thank
    You" slide (slide25.xml) survives, further down the slide list. After
    that removal `len(sldIdLst)` drops from 25 to 10, so the stock method
    starts counting new slide partnames again from 11 -- and by the 15th
    new slide added, `len(sldIdLst) + 1` reaches 25, exactly colliding
    with the still-present Thank You slide's partname. python-pptx then
    writes two different slide parts under the identical zip entry name;
    different readers resolve that ambiguity differently (PowerPoint keeps
    one, LibreOffice can render both), which is exactly the "one slide
    missing in the .pptx, one slide duplicated in the exported PDF" bug
    this fixes. This version instead computes one past the TRUE highest
    "slideN.xml" partname anywhere in the package, so it's correct
    regardless of any gap a prior removal left behind.
    """
    highest = 0
    for part in self.package.iter_parts():
        partname = str(part.partname)
        if not partname.startswith("/ppt/slides/slide"):
            continue
        digits = partname[len("/ppt/slides/slide"):].split(".", 1)[0]
        if digits.isdigit():
            highest = max(highest, int(digits))
    return PackURI("/ppt/slides/slide%d.xml" % (highest + 1))


PresentationPart._next_slide_partname = property(_gap_safe_next_slide_partname)

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from report_helpers import (
    new_slide, set_title, subtitle, add_text, rect, callout, stat_card,
    add_table, line_chart, heatmap, scatter_chart, grouped_bar_chart,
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


def render_completion_trend(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    line_chart(
        s, MARGIN_L, Emu(1750000), CONTENT_W, Emu(3300000),
        entry["categories"], {"Peer evaluations": entry["peer_values"], "Self evaluations": entry["self_values"]},
        colors=[NAVY, ORANGE], data_labels=True, label_size=7, y_min=0, y_max=100,
    )
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5300000), height=Emu(900000))
    return s


def render_team_wide_performance_table(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    headers = entry["headers"]
    n_cols = len(headers)
    widths = [0.05, 0.26] + [0.085] * (n_cols - 4) + [0.09, 0.1]
    col_w = [int(CONTENT_W * w) for w in widths]
    add_table(s, MARGIN_L, Emu(1700000), col_w, Emu(300000), headers, entry["rows"], font_size=8.5)
    add_text(s, entry.get("footnote", ""), MARGIN_L, Emu(1700000) + Emu(300000) * (len(entry["rows"]) + 1) + Emu(100000),
             CONTENT_W, Emu(250000), size=7.5, color=GRAY_TEXT)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5650000), height=Emu(850000))
    return s


def render_best_per_field(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    col_w = [int(CONTENT_W * w) for w in (0.3, 0.26, 0.2, 0.24)]
    add_table(s, MARGIN_L, Emu(1700000), col_w, Emu(320000), entry["headers"], entry["rows"], font_size=10)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5650000), height=Emu(850000))
    return s


def render_data_quality_signals(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    stats = entry["stats"]
    stat_w = int(CONTENT_W / len(stats)) - Emu(20000)
    for i, st in enumerate(stats):
        left = MARGIN_L + (stat_w + Emu(20000)) * i
        stat_card(s, left, Emu(1550000), stat_w, Emu(1000000), st["value"], st["label"])
    add_text(s, entry.get("table_heading", ""), MARGIN_L, Emu(2750000), CONTENT_W, Emu(240000),
             size=10.5, color=ORANGE, bold=True)
    headers = entry["table_headers"]
    col_w = [int(CONTENT_W * w) for w in (0.2, 0.16, 0.12, 0.52)]
    add_table(s, MARGIN_L, Emu(3050000), col_w, Emu(290000), headers, entry["rows"], font_size=9.5)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5700000), height=Emu(850000))
    return s


def render_trait_scatter(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    points = [tuple(p) for p in entry["points"]]
    highlights = entry.get("highlights", [])
    scatter_chart(s, MARGIN_L, Emu(1650000), Emu(6600000), Emu(3550000), points, highlights=highlights,
                  x_min=0, x_max=100)
    examples = entry.get("examples", [])
    ex_left = MARGIN_L + Emu(6800000)
    ex_w = CONTENT_W - Emu(6800000)
    ex_h = Emu(1650000)
    for i, ex in enumerate(examples[:2]):
        top = Emu(1650000) + ex_h * i
        add_text(s, ex["name"], ex_left, top, ex_w, Emu(260000), size=11, color=NAVY, bold=True, font=TITLE_FONT)
        add_text(s, ex["text"], ex_left, top + Emu(280000), ex_w, ex_h - Emu(300000), size=9.5, color=BODY_BLACK)
    callout(s, "WHAT THIS MEASURES", entry["callout"], top=Emu(5300000), height=Emu(900000))
    return s


def _casu_pct_tone(pct):
    # Same thresholds as the live Analytics tab's CASU Feedback card (casuPositivityTone).
    if pct >= 65:
        return GREEN_LINE
    if pct >= 45:
        return ORANGE
    return RED


def render_casu_feedback(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    cards = entry["cards"]
    n_cols = 3
    gap = Emu(150000)
    card_w = int((CONTENT_W - gap * (n_cols - 1)) / n_cols)
    # Sized so 3 rows + 2 inter-row gaps land clear of the callout box
    # below (top=5650000) — previously 1300000, which let row 3 run
    # ~100000 EMU past the callout top and get clipped by it.
    card_h = Emu(1200000)
    row_gap = Emu(100000)
    top0 = Emu(1650000)
    pill_w = Emu(620000)
    for i, c in enumerate(cards[:9]):
        row, col = divmod(i, n_cols)
        left = MARGIN_L + (card_w + gap) * col
        top = top0 + (card_h + row_gap) * row
        rect(s, left, top, card_w, card_h, fill=WHITE, line=NAVY, line_w=Pt(0.75))
        pct = c.get("pct")
        name_w = card_w - Emu(200000) - (pill_w if pct is not None else Emu(0))
        add_text(s, f"{c['field']} ({c['member_count']} members)", left + Emu(100000), top + Emu(80000),
                  name_w, Emu(300000), size=9.5, color=NAVY, bold=True)
        if pct is not None:
            tone = _casu_pct_tone(pct)
            pill_left = left + card_w - Emu(100000) - pill_w
            rect(s, pill_left, top + Emu(75000), pill_w, Emu(260000), fill=WHITE, line=tone, line_w=Pt(1),
                 shape=MSO_SHAPE.ROUNDED_RECTANGLE)
            add_text(s, f"{pct}% positive", pill_left, top + Emu(75000), pill_w, Emu(260000),
                      size=7.5, color=tone, bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
        add_text(s, c.get("body", ""), left + Emu(100000), top + Emu(380000), card_w - Emu(200000), card_h - Emu(420000),
                  size=8, color=BODY_BLACK)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5650000), height=Emu(850000))
    return s


def render_team_tags(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    headers = ["Tag", "Count · %"]
    col_w_half = [int((CONTENT_W - Emu(200000)) / 2 * w) for w in (0.75, 0.25)]
    add_text(s, "TOP STRENGTHS", MARGIN_L, Emu(1550000), Emu(5400000), Emu(240000), size=10.5, color=GREEN_LINE, bold=True)
    add_text(s, "TOP AREAS OF IMPROVEMENT", MARGIN_L + Emu((CONTENT_W - Emu(200000)) / 2) + Emu(200000), Emu(1550000),
             Emu(5400000), Emu(240000), size=10.5, color=ORANGE, bold=True)
    add_table(s, MARGIN_L, Emu(1850000), col_w_half, Emu(260000), headers, entry["strengths"][:10], font_size=9)
    add_table(s, MARGIN_L + int((CONTENT_W - Emu(200000)) / 2) + Emu(200000), Emu(1850000), col_w_half, Emu(260000),
              headers, entry["weaknesses"][:10], font_size=9)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5650000), height=Emu(850000))
    return s


def render_team_performance_trend(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    line_chart(s, MARGIN_L, Emu(1650000), Emu(7600000), Emu(3400000), entry["categories"],
               {"Total Peer Score": entry["values"]}, colors=[NAVY], data_labels=True, label_size=7)
    stat_x = MARGIN_L + Emu(7850000)
    stat_y = Emu(1700000)
    stat_w = CONTENT_W - Emu(7850000)
    for pa in entry["period_averages"]:
        stat_card(s, stat_x, stat_y, stat_w, Emu(950000), f"{pa['value']:.1f}", pa["label"])
        stat_y += Emu(1050000)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5300000), height=Emu(900000))
    return s


def render_self_vs_peer_sapa(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    grouped_bar_chart(s, MARGIN_L, Emu(1500000), CONTENT_W, Emu(1750000), entry["param_labels"],
                       {"Self": entry["self_values"], "Peer": entry["peer_values"]},
                       colors=[ORANGE, NAVY], label_size=7.5)
    add_text(s, "SAPA FACTOR BY ROLE · CALIBRATION SCALE", MARGIN_L, Emu(3400000), CONTENT_W, Emu(230000),
             size=11, color=NAVY, bold=True, font=TITLE_FONT)
    scale_left = MARGIN_L + Emu(300000)
    scale_w = CONTENT_W - Emu(600000)
    scale_y = Emu(4050000)
    rect(s, scale_left, scale_y, Emu(int(scale_w * 0.25)), Emu(50000), fill=RED)
    rect(s, scale_left + Emu(int(scale_w * 0.25)), scale_y, Emu(int(scale_w * 0.5)), Emu(50000), fill=GREEN_LINE)
    rect(s, scale_left + Emu(int(scale_w * 0.75)), scale_y, Emu(int(scale_w * 0.25)), Emu(50000), fill=ORANGE)
    for label, color, frac_left, frac_w in [
        ("UNDER-RATER", RED, 0, 0.25), ("ALIGNED", GREEN_LINE, 0.25, 0.5), ("OVER-RATER", ORANGE, 0.75, 0.25)
    ]:
        add_text(s, label, scale_left + Emu(int(scale_w * frac_left)), scale_y - Emu(260000),
                  Emu(int(scale_w * frac_w)), Emu(220000), size=9, color=color, bold=True, align=PP_ALIGN.CENTER)
    roles = sorted(entry["sapa_roles"], key=lambda r: r["value"])
    # Greedy anti-collision: walk roles left to right, place each label on the
    # first vertical track whose last-placed label is far enough away — a
    # fixed odd/even alternation isn't enough when 3+ roles cluster within a
    # few hundredths of each other (common on this scale), since two of them
    # can still land on the same track and merge into unreadable text.
    TRACK_H = Emu(340000)
    MIN_GAP = Emu(950000)
    track_last_x = []
    label_top_of = {}
    for i, r in enumerate(roles):
        frac = max(0.0, min(1.0, (r["value"] - 0.80) / 0.40))
        x = scale_left + Emu(int(scale_w * frac)) - Emu(45000)
        rect(s, x, scale_y - Emu(40000), Emu(90000), Emu(130000), fill=NAVY, shape=MSO_SHAPE.OVAL)
        track = next((t for t, last_x in enumerate(track_last_x) if (x - last_x) >= MIN_GAP), len(track_last_x))
        if track == len(track_last_x):
            track_last_x.append(x)
        else:
            track_last_x[track] = x
        label_top_of[i] = scale_y + Emu(110000) + TRACK_H * track
        add_text(s, f"{r['label']}\n{r['value']}", x - Emu(500000), label_top_of[i], Emu(1180000), TRACK_H,
                  size=8.5, color=NAVY, bold=True, align=PP_ALIGN.CENTER)
    tracks_used = max(1, len(track_last_x))
    ticks_y = scale_y + Emu(110000) + TRACK_H * tracks_used + Emu(60000)
    for tick in (0.80, 0.90, 1.00, 1.10, 1.20):
        frac = (tick - 0.80) / 0.40
        x = scale_left + Emu(int(scale_w * frac))
        add_text(s, f"{tick:.2f}", x - Emu(250000), ticks_y, Emu(500000), Emu(210000),
                  size=8, color=GRAY_TEXT, align=PP_ALIGN.CENTER)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=ticks_y + Emu(280000), height=Emu(650000))
    return s


def render_self_vs_peer_trend(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    line_chart(s, MARGIN_L, Emu(1750000), CONTENT_W, Emu(3300000), entry["categories"],
               {"Self": entry["self_values"], "Peer": entry["peer_values"]},
               colors=[ORANGE, NAVY], data_labels=True, label_size=7)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5300000), height=Emu(900000))
    return s


def render_field_traits_prose(prs, entry):
    s = new_slide(prs, 0)
    set_title(s, entry["title"])
    subtitle(s, entry["subtitle"])
    cards = entry["cards"]
    n_cols = 3
    gap = Emu(150000)
    card_w = int((CONTENT_W - gap * (n_cols - 1)) / n_cols)
    card_h = Emu(1550000)
    top0 = Emu(1650000)
    for i, c in enumerate(cards[:9]):
        row, col = divmod(i, n_cols)
        left = MARGIN_L + (card_w + gap) * col
        top = top0 + (card_h + Emu(100000)) * row
        rect(s, left, top, card_w, card_h, fill=WHITE, line=NAVY, line_w=Pt(0.75))
        add_text(s, f"{c['field']} ({c['member_count']} members)", left + Emu(100000), top + Emu(80000),
                  card_w - Emu(200000), Emu(300000), size=9.5, color=NAVY, bold=True)
        add_text(s, c.get("text", ""), left + Emu(100000), top + Emu(380000), card_w - Emu(200000), card_h - Emu(420000),
                  size=8, color=BODY_BLACK)
    callout(s, "WHAT THIS TELLS US", entry["callout"], top=Emu(5650000), height=Emu(850000))
    return s


RENDERERS = {
    "hall_of_recognition": render_hall_of_recognition,
    "recovery_after_dip": render_recovery_after_dip,
    "field_heatmap": render_field_heatmap,
    "most_positive_critical": render_most_positive_critical,
    "completion_trend": render_completion_trend,
    "team_wide_performance_table": render_team_wide_performance_table,
    "best_per_field": render_best_per_field,
    "data_quality_signals": render_data_quality_signals,
    "trait_scatter": render_trait_scatter,
    "casu_feedback": render_casu_feedback,
    "team_tags": render_team_tags,
    "team_performance_trend": render_team_performance_trend,
    "self_vs_peer_sapa": render_self_vs_peer_sapa,
    "self_vs_peer_trend": render_self_vs_peer_trend,
    "field_traits_prose": render_field_traits_prose,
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
