name: Fetch MoviesDooFree M3U

on:
  workflow_dispatch:
  schedule:
    - cron: '0 0 * * 3'
  push:
    paths:
      - 'fetch-moviesdoofree.js'
      - '.github/workflows/fetch-moviesdoofree.yml'

jobs:
  fetch:
    runs-on: ubuntu-22.04
    timeout-minutes: 60
    permissions:
      contents: write

    steps:
      - name: Checkout repo
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'

      - name: Install dependencies
        run: npm install axios cheerio

      - name: Fetch MoviesDooFree
        run: node fetch-moviesdoofree.js
        env:
          FORCE_RUN: 'true'

      - name: Commit outputs
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          git add -f moviesdoofree.m3u .seen_slugs.json
          git diff --staged --quiet || git commit -m "Update moviesdoofree.m3u (merge) [skip ci]"
          git pull --rebase -X theirs --autostash origin main || true
          git push
