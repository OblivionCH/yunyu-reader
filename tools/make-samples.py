#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 samples/ 下的测试样例（纯标准库，可重复执行）。
用法：python tools/make-samples.py
"""
import os, struct, zipfile, zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "samples")
os.makedirs(OUT, exist_ok=True)

PARAS = [
    "夜色从海面上升起来的时候，灯塔的光刚好扫过第三道防波堤。守塔人把旧收音机的音量拧小了一格，听见远处传来一声很轻的汽笛，像是有人在很远的地方唤他的名字。",
    "他翻开那本被海风吹得发胀的笔记本，扉页上还留着多年前的字迹：凡是记住的东西，都不会真正沉没。墨水已经褪成淡褐色，可每个字都还站得笔直。",
    "书架最上层放着一只木匣，匣子里没有金银，只有一叠写满批注的海图。每一张图的边角都标着日期与风向，像是在替某段无人知晓的航行作证。",
    "“你又在看这些旧东西。”送补给的小船靠岸时，船夫这样对他说，“现在的人只看屏幕，谁还读纸上的字？”守塔人笑了笑，没有回答，只把一盏灯芯拨得更亮了些。",
    "其实他并不反对屏幕。他只是觉得，文字需要有地方安放：一页一页翻过去，停在某一句上，合上之后明天还能从原处继续。这件事本身，就是一种温柔的秩序。",
    "雨是在后半夜来的。雨点敲在玻璃上，密密匝匝，像有人在门外用指尖轻轻叩问。他起身关窗，顺手从书架上抽出一本薄薄的册子，就着灯光读到天亮。",
    "读到第三十七页时，他停下来，把书签夹进书页之间。那枚书签是用旧海图裁的，上面印着一小段等高线，弯弯曲曲，像一条从山脚通向云里的路。",
    "天亮以后，海面平静得像一张摊开的宣纸。鸥鸟掠过水面，留下一道细白的痕。守塔人把昨夜读过的句子抄进笔记本，又在旁边画了一座很小的岛。",
    "岛上有树，有井，有一间只放得下一张书桌的小屋。他在图下写道：等潮水退去，从这里出发，走四百步，就能捡到一枚被浪磨圆的玻璃。",
    "他不知道这些话写给谁听。也许只是写给很多年以后，另一个在夜里睡不着、随手点亮一盏灯的人。灯光落在纸上，字就活了，像潮水重新回到沙滩。",
    "中午的时候，一艘白色的考察船从北方驶来，在灯塔下停了半小时。船上的人向他讨了一壶热水，又问他一个人在岛上会不会觉得闷。",
    "“不会。”他说，“这里有很多房间。”客人愣了一下，顺着他手指的方向看去，才明白他说的是书架上的那些书：每一本都是一个房间，推门进去，可以坐很久。",
    "客人临走前留下了一本新书，封面是深蓝色的，像正午的海。守塔人把它放在最靠近窗口的一层，打算等下一个起风的夜晚再读。",
    "傍晚的云被夕阳烧成了橘红色。他坐在门外的石阶上，听见潮声一阵一阵地涌上来，又退下去。时间在这里过得很慢，慢到足够把一本书从头到尾读完。",
    "夜里，灯塔的光又一次转过来，照亮了桌上摊开的书页。风吹动纸角，哗啦响了一声，像有人在很远的地方翻过一页，又轻轻合上。",
]

def para(n, seed=0):
    out = []
    for i in range(n):
        out.append(PARAS[(i + seed) % len(PARAS)])
    return "\n\n".join("　　" + p for p in out)

# ---------- 1. UTF-8 小说（含章节） ----------
def make_txt_utf8():
    chapters = [
        ("序章 灯塔与旧书", 6, 0),
        ("第一章 潮水送来的木匣", 9, 3),
        ("第二章 雨夜来客", 8, 6),
        ("第三章 图上的小岛", 9, 9),
        ("第四章 白色考察船", 7, 1),
        ("第五章 慢下来的时间", 8, 4),
        ("后记 合上的一页", 4, 7),
    ]
    parts = ["星海拾遗\n\n作者：云屿示例\n\n简介：一份用于测试阅读器排版、目录与进度的样例文本。\n"]
    for title, n, seed in chapters:
        parts.append("\n\n" + title + "\n\n" + para(n, seed) + "\n")
    text = "".join(parts)
    with open(os.path.join(OUT, "示例小说-星海拾遗.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)

# ---------- 2. GBK 文本 ----------
def make_txt_gbk():
    text = ("旧编码样例\n\n第一章 青石巷\n\n" + para(5, 2) + "\n\n第二章 渡口\n\n" + para(5, 8) + "\n\n第三章 归途\n\n" + para(4, 5) + "\n")
    with open(os.path.join(OUT, "旧编码样例-GBK.txt"), "wb") as f:
        f.write(text.encode("gb18030"))

# ---------- 3. Markdown ----------
def make_md():
    md = """# 云屿读书 · 使用说明

> 这是一份 Markdown 样例，用来测试标题大纲、列表、引用、代码块与表格的排版。

## 一、这是什么

**云屿读书** 是一个只做「读」这件事的阅读器：

- 书库放在 GitHub 仓库的 `books/` 目录里，软件本身不内置任何书；
- 也可以把本机文件导入本机书架，保留原来的子目录结构；
- 支持调整书名、移动到其他目录、删除。

## 二、支持的格式

| 格式 | 扩展名 | 状态 |
| --- | --- | --- |
| EPUB | .epub | 已支持 |
| PDF | .pdf | 已支持 |
| 纯文本 | .txt | 已支持（自动识别 UTF-8 / GBK） |
| Markdown | .md | 已支持 |
| 网页 | .html | 已支持（会过滤脚本） |
| 图片 | .png .jpg .webp .gif | 已支持 |

## 三、阅读小技巧

1. 点屏幕中间可以隐藏 / 显示工具栏；
2. 点屏幕左右两侧翻页，翻页模式下也可以左右滑动；
3. 底部滑杆可以拖动到全书任意位置；
4. 右上角的书签图标可以收藏当前位置，稍后在「书签」里跳回。

### 代码块示例

```js
const book = await shelf.open('示例/欢迎使用云屿读书.txt');
reader.next();
```

### 引用

> 凡是记住的东西，都不会真正沉没。

## 四、接下来

更多能力（划线笔记、全文搜索、朗读、进度云同步）会在后续版本逐步加入。
"""
    with open(os.path.join(OUT, "说明文档.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(md)

# ---------- 4. HTML（含脚本标签，验证过滤） ----------
def make_html():
    html = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>网页文章样例</title>
<style>body{background:#000;color:#0f0}</style>
<script>window.__xss = 'should-not-run';</script>
</head><body>
<h1>网页文章样例</h1>
<p>这是一段来自 HTML 文件的正文。阅读器会移除脚本与样式，只保留可读的内容，并套用当前的阅读主题。</p>
<h2>第一节 排版</h2>
<p>段落、标题、列表、引用与链接都可以正常显示。</p>
<ul><li>第一项：正文自动换行</li><li>第二项：跟随主题与字号</li><li>第三项：链接可点击</li></ul>
<h2>第二节 安全</h2>
<p>原始文件里的 <code>&lt;script&gt;</code> 标签已被过滤，不会执行。示例：<a href="https://github.com/OblivionCH/yunyu-reader">项目仓库</a>。</p>
<blockquote>读书之法，在循序而渐进，熟读而精思。</blockquote>
<h2>第三节 结尾</h2>
<p>滚动阅读时，底部进度会随滚动位置变化；打开目录可以按标题跳转。</p>
</body></html>
"""
    with open(os.path.join(OUT, "网页文章样例.html"), "w", encoding="utf-8", newline="\n") as f:
        f.write(html)

# ---------- 5. EPUB ----------
def make_epub():
    chapters = [
        ("第一章 纸页上的港口", 8, 1),
        ("第二章 会发光的书签", 9, 5),
        ("第三章 夜航", 8, 10),
        ("第四章 归位", 6, 13),
    ]
    css = """body{font-family:serif;line-height:1.8;margin:0;padding:0;color:#2b2620;background:#fbf7ee;}
h2{font-size:1.35em;margin:1.2em 0 .8em;font-weight:700;}
p{text-indent:2em;margin:0 0 .9em;text-align:justify;}
.lead{text-indent:0;color:#7a6a55;font-size:.92em;}
"""
    def xhtml(title, body):
        return ('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n'
                '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">\n'
                '<head><meta charset="utf-8"/><title>%s</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n'
                '<body>%s</body>\n</html>\n' % (title, body))

    files = {}
    files["OEBPS/style.css"] = css
    nav_items = []
    spine = []
    for i, (title, n, seed) in enumerate(chapters, 1):
        ps = "\n".join("<p>%s</p>" % PARAS[(j + seed) % len(PARAS)] for j in range(n))
        body = '<h2 id="c%d">%s</h2>\n%s' % (i, title, ps)
        files["OEBPS/ch%d.xhtml" % i] = xhtml(title, body)
        nav_items.append('<li><a href="ch%d.xhtml">%s</a></li>' % (i, title))
        spine.append('<itemref idref="ch%d"/>' % i)

    nav = ('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n'
           '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">\n'
           '<head><meta charset="utf-8"/><title>目录</title></head><body>\n'
           '<nav epub:type="toc" id="toc"><h1>目录</h1><ol>\n' + "\n".join(nav_items) + '\n</ol></nav>\n</body></html>\n')
    files["OEBPS/nav.xhtml"] = nav

    ncx_points = []
    for i, (title, n, seed) in enumerate(chapters, 1):
        ncx_points.append('<navPoint id="np%d" playOrder="%d"><navLabel><text>%s</text></navLabel><content src="ch%d.xhtml"/></navPoint>' % (i, i, title, i))
    ncx = ('<?xml version="1.0" encoding="utf-8"?>\n'
           '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:yunyu:sample:epub"/></head>\n'
           '<docTitle><text>纸页上的港口</text></docTitle><navMap>' + "".join(ncx_points) + '</navMap></ncx>\n')
    files["OEBPS/toc.ncx"] = ncx

    manifest = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
                '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
                '<item id="css" href="style.css" media-type="text/css"/>']
    for i in range(1, len(chapters) + 1):
        manifest.append('<item id="ch%d" href="ch%d.xhtml" media-type="application/xhtml+xml"/>' % (i, i))
    opf = ('<?xml version="1.0" encoding="utf-8"?>\n'
           '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="zh-CN">\n'
           '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
           '<dc:identifier id="uid">urn:yunyu:sample:epub</dc:identifier>\n'
           '<dc:title>纸页上的港口</dc:title>\n<dc:creator>云屿示例</dc:creator>\n<dc:language>zh-CN</dc:language>\n'
           '<meta property="dcterms:modified">2026-12-28T04:00:00Z</meta>\n</metadata>\n'
           '<manifest>\n' + "\n".join(manifest) + '\n</manifest>\n'
           '<spine toc="ncx">\n' + "\n".join(spine) + '\n</spine>\n</package>\n')
    files["OEBPS/content.opf"] = opf
    files["META-INF/container.xml"] = ('<?xml version="1.0" encoding="utf-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n</container>\n')
    files["mimetype"] = "application/epub+zip"

    path = os.path.join(OUT, "样例电子书.epub")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        zi = zipfile.ZipInfo("mimetype")
        zi.compress_type = zipfile.ZIP_STORED
        z.writestr(zi, files.pop("mimetype"))
        for name, content in files.items():
            z.writestr(name, content.encode("utf-8"))

# ---------- 6. PNG（渐变封面图） ----------
def make_png():
    W, H = 600, 840
    rows = []
    for y in range(H):
        row = bytearray([0])
        for x in range(W):
            t = y / H
            s = x / W
            r = int(38 + 60 * t + 36 * s)
            g = int(84 + 44 * (1 - t) + 20 * s)
            b = int(118 + 50 * (1 - t) - 20 * s)
            if abs(x - W * 0.5) < 110 and abs(y - H * 0.46) < 3:
                r, g, b = 236, 226, 200
            if abs(y - H * 0.56) < 2 and abs(x - W * 0.5) < 70:
                r, g, b = 236, 226, 200
            row += bytes((max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b))))
        rows.append(bytes(row))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)

    raw = b"".join(rows)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(os.path.join(OUT, "封面插图.png"), "wb") as f:
        f.write(png)

if __name__ == "__main__":
    make_txt_utf8()
    make_txt_gbk()
    make_md()
    make_html()
    make_epub()
    make_png()
    print("samples generated ->", OUT)
