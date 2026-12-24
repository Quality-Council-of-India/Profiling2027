from pptx.util import Emu, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.chart.data import CategoryChartData, XyChartData
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION, XL_LABEL_POSITION, XL_MARKER_STYLE
from pptx.oxml.ns import qn

# ---- Template-matched palette & fonts -----------------------------------
NAVY = RGBColor(0x00, 0x20, 0x60)        # template's title/header navy
GRAY_ACCENT = RGBColor(0xBF, 0xBF, 0xBF)  # template's accent bar / rule gray
GRAY_TEXT = RGBColor(0x59, 0x59, 0x59)
BODY_BLACK = RGBColor(0x00, 0x00, 0x00)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
GREEN_CALLOUT_FILL = RGBColor(0xE2, 0xEF, 0xDA)   # accent6 (70AD47) lumMod20/lumOff80 tint
GREEN_LINE = RGBColor(0x70, 0xAD, 0x47)
ORANGE = RGBColor(0xED, 0x7D, 0x31)       # theme accent2
RED = RGBColor(0xC0, 0x00, 0x00)
TABLE_BORDER = RGBColor(0x9C, 0x9C, 0x9C)
ROW_ALT_FILL = RGBColor(0xF2, 0xF2, 0xF2)
CARD_FILL = RGBColor(0xF7, 0xF7, 0xF7)

TITLE_FONT = "Garamond"
BODY_FONT = "Arial"

SLIDE_W = Emu(12192000)
SLIDE_H = Emu(6858000)
MARGIN_L = Emu(548640)
CONTENT_W = Emu(11094415)
CONTENT_TOP = Emu(1080000)
CONTENT_BOTTOM = Emu(6350000)  # keep clear of the footer rule/page number


def new_slide(prs, layout_index=0):
    """Add a slide from the template's own DEFAULT layout (master 1), so the
    background triangle graphic, accent bar, footer rule and page-number field
    are all inherited automatically."""
    layout = prs.slide_masters[0].slide_layouts[layout_index]
    return prs.slides.add_slide(layout)


def _set_run(run, text, size, color, bold=True, font=TITLE_FONT, italic=False, underline=False):
    run.text = text
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    run.font.underline = underline
    run.font.name = font
    run.font.color.rgb = color


def set_title(slide, text, size=26):
    """Fill the layout's inherited title placeholder with explicit Garamond/navy
    styling (matching the template's own slides, which set this explicitly rather
    than relying purely on inheritance)."""
    title_ph = slide.shapes.title
    tf = title_ph.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.LEFT
    run = p.add_run() if not p.runs else p.runs[0]
    _set_run(run, text, size, NAVY, bold=True, font=TITLE_FONT)
    return title_ph


def subtitle(slide, text, top=Emu(900000), size=12.5, color=GRAY_TEXT, italic=False):
    box = slide.shapes.add_textbox(MARGIN_L, top, CONTENT_W, Emu(260000))
    tf = box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    run = p.add_run()
    _set_run(run, text, size, color, bold=False, font=BODY_FONT, italic=italic)
    return box


def _kill_bullet(p):
    pPr = p._pPr
    if pPr is None:
        pPr = p._p.get_or_add_pPr()
    for tag in ("a:buChar", "a:buAutoNum", "a:buNone"):
        el = pPr.find(qn(tag))
        if el is not None:
            pPr.remove(el)
    pPr.append(pPr.makeelement(qn("a:buNone"), {}))


def add_text(slide, text, left, top, width, height, size=11, color=BODY_BLACK, bold=False,
             font=BODY_FONT, align=PP_ALIGN.LEFT, anchor=None, line_spacing=None, wrap=True,
             italic=False, underline=False):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = wrap
    if anchor:
        tf.vertical_anchor = anchor
    lines = text.split("\n")
    for i, line in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        _kill_bullet(p)
        if line_spacing:
            p.line_spacing = line_spacing
        run = p.add_run()
        _set_run(run, line, size, color, bold=bold, font=font, italic=italic, underline=underline)
    return box


def rect(slide, left, top, width, height, fill=None, line=None, line_w=Pt(1), shape=MSO_SHAPE.RECTANGLE):
    shp = slide.shapes.add_shape(shape, left, top, width, height)
    if fill is not None:
        shp.fill.solid()
        shp.fill.fore_color.rgb = fill
    else:
        shp.fill.background()
    if line is not None:
        shp.line.color.rgb = line
        shp.line.width = line_w
    else:
        shp.line.fill.background()
    shp.shadow.inherit = False
    # strip the <p:style> ref python-pptx attaches by default: it points at theme
    # effect/line/fill styles that can reintroduce a shadow even after shadow.inherit=False
    style_el = shp._element.find(qn("p:style"))
    if style_el is not None:
        shp._element.remove(style_el)
    return shp


def callout(slide, label, body_text, left=MARGIN_L, top=Emu(5250000), width=CONTENT_W, height=Emu(950000)):
    rect(slide, left, top, width, height, fill=GREEN_CALLOUT_FILL)
    add_text(slide, label, left + Emu(220000), top + Emu(110000), width - Emu(440000), Emu(230000),
             size=11.5, color=NAVY, bold=True, font=TITLE_FONT, underline=True)
    add_text(slide, body_text, left + Emu(220000), top + Emu(360000), width - Emu(440000), height - Emu(420000),
             size=11, color=BODY_BLACK, font=BODY_FONT)


def stat_card(slide, left, top, width, height, value, label, value_color=NAVY, fill=CARD_FILL, line=GRAY_ACCENT):
    rect(slide, left, top, width, height, fill=fill, line=line, line_w=Pt(0.75))
    add_text(slide, value, left + Emu(150000), top + Emu(80000), width - Emu(300000), Emu(380000),
              size=20, color=value_color, bold=True, font=TITLE_FONT)
    add_text(slide, label, left + Emu(150000), top + Emu(470000), width - Emu(300000), height - Emu(520000),
              size=9.5, color=GRAY_TEXT, font=BODY_FONT)


def _set_cell(cell, text, size=10.5, color=BODY_BLACK, bold=False, fill=None, align=PP_ALIGN.LEFT,
              font=BODY_FONT, anchor=MSO_ANCHOR.MIDDLE):
    cell.vertical_anchor = anchor
    cell.margin_left = Emu(68580)
    cell.margin_right = Emu(68580)
    cell.margin_top = Emu(18288)
    cell.margin_bottom = Emu(18288)
    if fill is not None:
        cell.fill.solid()
        cell.fill.fore_color.rgb = fill
    else:
        cell.fill.solid()
        cell.fill.fore_color.rgb = WHITE
    tf = cell.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = align
    run = p.add_run()
    _set_run(run, text, size, color, bold=bold, font=font)


def add_table(slide, left, top, col_widths, row_height, headers, rows, font_size=10.5,
              header_fill=NAVY, header_color=WHITE, alt_row_fill=ROW_ALT_FILL, highlight_cells=None):
    """Native pptx table, correctly sized (graphicFrame extent kept in sync with the
    actual sum of column widths / row heights) to avoid the OOXML corruption this
    deck's build history ran into when that invariant was broken.
    rows: list of lists of (text, color, bold, align) or plain strings.
    highlight_cells: optional set of (row_idx, col_idx) [0-indexed, header excluded]
    to draw with a navy border (e.g. to mark the single highest value)."""
    n_cols = len(headers)
    n_rows = len(rows) + 1
    total_w = sum(col_widths)
    total_h = row_height * n_rows
    gframe = slide.shapes.add_table(n_rows, n_cols, left, top, Emu(total_w), Emu(total_h))
    tbl = gframe.table
    for i, w in enumerate(col_widths):
        tbl.columns[i].width = Emu(w)
    for r in range(n_rows):
        tbl.rows[r].height = Emu(row_height)
    # header
    for i, h in enumerate(headers):
        _set_cell(tbl.cell(0, i), h, size=font_size, color=header_color, bold=True,
                  fill=header_fill, align=PP_ALIGN.CENTER)
    for ridx, row in enumerate(rows):
        fill = alt_row_fill if ridx % 2 == 1 else WHITE
        for cidx, cell in enumerate(row):
            if isinstance(cell, tuple):
                text, color, bold, align = (list(cell) + [BODY_BLACK, False, PP_ALIGN.LEFT])[:4]
            else:
                text, color, bold, align = cell, BODY_BLACK, False, PP_ALIGN.LEFT
            cell_fill = fill
            _set_cell(tbl.cell(ridx + 1, cidx), str(text), size=font_size, color=color, bold=bold,
                      fill=cell_fill, align=align)
    # enforce the frame extent explicitly (belt-and-braces against any python-pptx
    # internal drift between column/row sizing and the graphicFrame's own xfrm)
    gframe.width = Emu(total_w)
    gframe.height = Emu(total_h)
    assert gframe.width == sum(tbl.columns[i].width for i in range(n_cols)), "table width mismatch"
    assert gframe.height == sum(tbl.rows[r].height for r in range(n_rows)), "table height mismatch"
    return gframe, tbl


def line_chart(slide, left, top, width, height, categories, series_dict, colors=None,
               data_labels=False, y_min=None, y_max=None, label_size=8, label_positions=None):
    data = CategoryChartData()
    data.categories = categories
    for name, values in series_dict.items():
        data.add_series(name, values)
    gframe = slide.shapes.add_chart(XL_CHART_TYPE.LINE_MARKERS, left, top, width, height, data)
    chart = gframe.chart
    chart.has_title = False
    chart.has_legend = len(series_dict) > 1
    if chart.has_legend:
        chart.legend.position = XL_LEGEND_POSITION.BOTTOM
        chart.legend.include_in_layout = False
        chart.legend.font.size = Pt(9)
    cat_ax = chart.category_axis
    cat_ax.tick_labels.font.size = Pt(9)
    val_ax = chart.value_axis
    val_ax.tick_labels.font.size = Pt(9)
    if y_min is not None:
        val_ax.minimum_scale = y_min
    if y_max is not None:
        val_ax.maximum_scale = y_max
    plot = chart.plots[0]
    if colors:
        for i, s in enumerate(plot.series):
            if i < len(colors):
                s.format.line.color.rgb = colors[i]
                s.format.line.width = Pt(2.25)
                s.marker.format.fill.solid()
                s.marker.format.fill.fore_color.rgb = colors[i]
    if data_labels:
        for i, s in enumerate(plot.series):
            s.has_data_labels = True
            dl = s.data_labels
            dl.show_value = True
            dl.font.size = Pt(label_size)
            dl.number_format = "0.0"
            dl.number_format_is_linked = False
            if label_positions and i < len(label_positions) and label_positions[i]:
                dl.position = label_positions[i]
    return gframe


def bar_chart(slide, left, top, width, height, categories, values, color=NAVY, data_labels=True):
    data = CategoryChartData()
    data.categories = categories
    data.add_series("", values)
    gframe = slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, left, top, width, height, data)
    chart = gframe.chart
    chart.has_title = False
    chart.has_legend = False
    plot = chart.plots[0]
    plot.series[0].format.fill.solid()
    plot.series[0].format.fill.fore_color.rgb = color
    if data_labels:
        plot.has_data_labels = True
        plot.data_labels.font.size = Pt(9.5)
        plot.data_labels.number_format = "0.00"
        plot.data_labels.number_format_is_linked = False
    cat_ax = chart.category_axis
    cat_ax.tick_labels.font.size = Pt(9.5)
    val_ax = chart.value_axis
    val_ax.tick_labels.font.size = Pt(9.5)
    return gframe


def grouped_bar_chart(slide, left, top, width, height, categories, series_dict, colors=None,
                       data_labels=True, y_min=None, label_size=8):
    data = CategoryChartData()
    data.categories = categories
    for name, values in series_dict.items():
        data.add_series(name, values)
    gframe = slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, left, top, width, height, data)
    chart = gframe.chart
    chart.has_title = False
    chart.has_legend = len(series_dict) > 1
    if chart.has_legend:
        chart.legend.position = XL_LEGEND_POSITION.BOTTOM
        chart.legend.include_in_layout = False
        chart.legend.font.size = Pt(9)
    plot = chart.plots[0]
    if colors:
        for i, s in enumerate(plot.series):
            if i < len(colors):
                s.format.fill.solid()
                s.format.fill.fore_color.rgb = colors[i]
    if data_labels:
        for s in plot.series:
            s.has_data_labels = True
            dl = s.data_labels
            dl.show_value = True
            dl.font.size = Pt(label_size)
            dl.number_format = "0.00"
            dl.number_format_is_linked = False
    cat_ax = chart.category_axis
    cat_ax.tick_labels.font.size = Pt(9)
    val_ax = chart.value_axis
    val_ax.tick_labels.font.size = Pt(9)
    if y_min is not None:
        val_ax.minimum_scale = y_min
    return gframe


def scatter_chart(slide, left, top, width, height, points, highlights=None,
                   x_min=None, x_max=None, y_min=None, y_max=None, highlight_colors=None):
    data = XyChartData()
    s0 = data.add_series("Team")
    for x, y in points:
        s0.add_data_point(x, y)
    highlights = highlights or []
    for h in highlights:
        s = data.add_series(h["label"])
        s.add_data_point(h["x"], h["y"])
    gframe = slide.shapes.add_chart(XL_CHART_TYPE.XY_SCATTER, left, top, width, height, data)
    chart = gframe.chart
    chart.has_title = False
    chart.has_legend = False
    plot = chart.plots[0]
    series_list = plot.series
    series_list[0].marker.style = XL_MARKER_STYLE.CIRCLE
    series_list[0].marker.size = 5
    series_list[0].marker.format.fill.solid()
    series_list[0].marker.format.fill.fore_color.rgb = GRAY_ACCENT
    series_list[0].format.line.fill.background()
    colors = highlight_colors or [RED, GREEN_LINE, ORANGE]
    for i, h in enumerate(highlights):
        s = series_list[i + 1]
        s.marker.style = XL_MARKER_STYLE.CIRCLE
        s.marker.size = 11
        c = colors[i % len(colors)]
        s.marker.format.fill.solid()
        s.marker.format.fill.fore_color.rgb = c
        s.format.line.fill.background()
    xax = chart.category_axis
    yax = chart.value_axis
    xax.tick_labels.font.size = Pt(9)
    yax.tick_labels.font.size = Pt(9)
    if x_min is not None:
        xax.minimum_scale = x_min
    if x_max is not None:
        xax.maximum_scale = x_max
    if y_min is not None:
        yax.minimum_scale = y_min
    if y_max is not None:
        yax.maximum_scale = y_max
    return gframe


def _lerp_color(c1, c2, t):
    return RGBColor(
        int(c1[0] + (c2[0] - c1[0]) * t),
        int(c1[1] + (c2[1] - c1[1]) * t),
        int(c1[2] + (c2[2] - c1[2]) * t),
    )

HEAT_LOW = (0xFF, 0xFF, 0xFF)
HEAT_HIGH = (0x00, 0x20, 0x60)


def heatmap(slide, left, top, width, row_labels, col_labels, matrix, vmin, vmax,
            row_h=Emu(300000), label_w=Emu(2550000), header_h=Emu(480000), font_size=9,
            row_avgs=None, col_avgs=None, max_cell=None):
    """matrix: list (per row_label) of lists (per col_label) of numeric values.
    row_avgs: optional list of per-row averages, rendered as a bordered extra column.
    col_avgs: optional list of per-column averages, rendered as a bordered extra bottom row.
    max_cell: optional (row_idx, col_idx) of the single highest value, outlined gold."""
    n_cols = len(col_labels)
    avg_col_w = Emu(820000)
    grid_w = width - label_w - (avg_col_w if row_avgs else Emu(0))
    cell_w = Emu(int(grid_w / n_cols))
    for i, c in enumerate(col_labels):
        add_text(slide, c, left + label_w + cell_w * i, top, cell_w, header_h,
                 size=8.3, color=GRAY_TEXT, bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.BOTTOM)
    if row_avgs is not None:
        add_text(slide, "Field\nAvg.", left + label_w + cell_w * n_cols, top, avg_col_w, header_h,
                 size=8.3, color=NAVY, bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.BOTTOM)
    y = top + header_h
    for r, row_label in enumerate(row_labels):
        add_text(slide, row_label, left, y, label_w - Emu(91440), row_h,
                  size=font_size, color=BODY_BLACK, anchor=MSO_ANCHOR.MIDDLE, wrap=True)
        for c, val in enumerate(matrix[r]):
            t = 0 if vmax == vmin else max(0, min(1, (val - vmin) / (vmax - vmin)))
            fill = _lerp_color(HEAT_LOW, HEAT_HIGH, t)
            cell_left = left + label_w + cell_w * c
            is_max = max_cell is not None and (r, c) == max_cell
            box = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, cell_left, y, cell_w, row_h)
            box.fill.solid()
            box.fill.fore_color.rgb = fill
            box.line.color.rgb = RGBColor(0xD9, 0xA5, 0x00) if is_max else WHITE
            box.line.width = Pt(2.25) if is_max else Pt(0.75)
            box.shadow.inherit = False
            text_color = WHITE if t > 0.55 else NAVY
            add_text(slide, f"{val:.2f}" + (" \u2605" if is_max else ""), cell_left, y, cell_w, row_h,
                      size=font_size, color=text_color, bold=(t > 0.55 or is_max), align=PP_ALIGN.CENTER,
                      anchor=MSO_ANCHOR.MIDDLE)
        if row_avgs is not None:
            avg_left = left + label_w + cell_w * n_cols
            rect(slide, avg_left, y, avg_col_w, row_h, fill=RGBColor(0xEA, 0xEA, 0xEA), line=WHITE, line_w=Pt(0.75))
            add_text(slide, f"{row_avgs[r]:.2f}", avg_left, y, avg_col_w, row_h, size=font_size, color=NAVY,
                      bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
        y += row_h
    if col_avgs is not None:
        add_text(slide, "Team Avg.", left, y, label_w - Emu(91440), row_h, size=font_size, color=NAVY,
                  bold=True, anchor=MSO_ANCHOR.MIDDLE)
        for c, val in enumerate(col_avgs):
            cell_left = left + label_w + cell_w * c
            rect(slide, cell_left, y, cell_w, row_h, fill=RGBColor(0xEA, 0xEA, 0xEA), line=WHITE, line_w=Pt(0.75))
            add_text(slide, f"{val:.2f}", cell_left, y, cell_w, row_h, size=font_size, color=NAVY, bold=True,
                      align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE)
        y += row_h
    return y


def move_slide(prs, old_index, new_index):
    xml_slides = prs.slides._sldIdLst
    slides = list(xml_slides)
    xml_slides.remove(slides[old_index])
    xml_slides.insert(new_index, slides[old_index])
