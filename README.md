# Wife Decoder

**[Open the app](https://irishfan3124.github.io/wife-decoder/)**

A small web app for husbands who mean well and text badly.

- **Soften my text**: type what you were going to send and get a friendlier version that keeps your point, plus the phrases that could sting and why.
- **Decode her text**: paste a message from your wife and get its likely meaning, the tone, other ways to read it, and a kind reply.

It makes a guess from a few words of text. It can't read minds, and sometimes "fine" just means fine. When it matters, ask her.

## Using it

**With a Claude API key:** create one in the [Claude Console](https://platform.claude.com/), then add it under "Add your API key". Usage is billed to your own account, usually a few cents or less per message.

**Without a key:** fill in the form and press "Copy as a prompt", then paste it into any AI chat.

## Privacy

- There is no server, tracking or message history. Messages you submit go from your browser straight to the Claude API, under [Anthropic's terms and privacy policy](https://www.anthropic.com/legal).
- Your key stays in your browser and is forgotten when you close the tab, unless you tick "Remember it on this device". Don't tick it on a shared computer.
- You're pasting someone else's words too. Leave out anything she wouldn't want shared.

## Running it yourself

Needs Node.js 24.

```bash
npm install
npm run dev
```

`npm run build` creates the static site in `dist`. After that, `npm test` checks it in Chrome with the Claude API stubbed, so it needs no key and costs nothing.

The instructions given to Claude are in [`src/prompts.js`](src/prompts.js). That's the file to change if you want different advice. The model is set in [`src/claude.js`](src/claude.js).

If you fork this, pushing to `main` deploys to GitHub Pages once you set Settings → Pages → Source to "GitHub Actions".

## License

[MIT](LICENSE)
