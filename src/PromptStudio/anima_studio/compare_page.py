"""Serve /compare as an independent document, including on older page updaters."""

PAGE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>作品对比 · Anima Studio</title>
<script src="/static/theme.js?v=5"></script>
<link rel="stylesheet" href="/static/compare.css?v=1">
</head>
<body>
<header>
<div><span class="brand">Anima Studio</span><h1>作品对比</h1><span id="count"></span></div>
<div><label>图片大小 <input id="size" type="range" min="250" max="720" value="368"></label><button id="refresh">刷新</button></div>
</header>
<main>
<p id="status" role="status">读取本地作品…</p>
<div id="summary"></div>
<section id="items" aria-label="作品与参数差异"></section>
<button id="more" hidden>下一组</button>
</main>
<script src="/static/compare.js?v=1"></script>
</body>
</html>
"""
