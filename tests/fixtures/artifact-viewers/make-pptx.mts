// PPTX 预览夹具由 python-pptx 生成（默认模板，结构完整：theme/master/layout）。
// 手写的最小 OOXML 会让 pptx-preview 在渲染图表/配色时抛出异步异常，不适合
// 作为渲染夹具。重新生成：
//   python3 -c 'from pptx import Presentation; ...'（见下方脚本）
/*
from pptx import Presentation
prs = Presentation()
for i, title in enumerate(["Overview", "Architecture", "Roadmap"], 1):
    slide = prs.slides.add_slide(prs.slide_layouts[0])
    slide.shapes.title.text = f"Slide {i}: {title}"
    slide.placeholders[1].text_frame.text = f"Body copy for slide {i}"
prs.save("tests/fixtures/artifact-viewers/deck.pptx")
*/
export {};
