# 网页搜索

网页搜索接入 DSH 的 `web_search` 和 `web_fetch` 工具，支持 Exa、Bing、DuckDuckGo、SearXNG、Tavily、DeepSeek 和 OpenAI 搜索服务。自动选择模式依次使用 Exa、Bing、DuckDuckGo 和已配置的 SearXNG；多源聚合模式会合并重复来源及其内容。

Exa 和 Tavily 返回网页正文时，搜索结果会包含带来源链接的正文摘录，并限制输出长度。其他来源提供摘要；智能体可以调用 `web_fetch` 读取选定网页的正文。搜索和网页内容作为外部资料处理，回答时应引用相关来源。
