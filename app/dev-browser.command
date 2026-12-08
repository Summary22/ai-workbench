#!/bin/zsh
# AI 工作台启动器：先采集数据，再用默认浏览器打开
cd "$(dirname "$0")/.." || exit 1

if command -v python3 >/dev/null 2>&1; then
  python3 scripts/collect.py
  if [ $? -ne 0 ]; then
    echo "数据采集失败，将使用上次生成的数据。"
  fi
else
  echo "未找到 python3，跳过数据采集，使用上次生成的数据。"
fi

open "index.html"
