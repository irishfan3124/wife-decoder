# Wife Decoder

**[Open the app](https://irishfan3124.github.io/wife-decoder/)**

A small web app for husbands who mean well and text badly.

- **Soften my text**: type what you were going to send and get a friendlier version that keeps your point, plus the phrases that could sting and why.
- **Decode her text**: paste a message from your wife and get its likely meaning, the tone, other ways to read it, and a kind reply.

It makes a guess from a few words of text. It can't read minds, and sometimes "fine" just means fine. When it matters, ask her.

## Using it

Both ways use your own ChatGPT account. No API key needed.

**On the website:** open [the app](https://irishfan3124.github.io/wife-decoder/), fill in the form and press "Copy and open ChatGPT". Paste into the message box and send. Nothing to install, and it works on a phone.

**On your computer, with answers right in the app:**

1. Install [Node.js](https://nodejs.org/) 22.12 or newer.
2. On [the website](https://irishfan3124.github.io/wife-decoder/), open "Get answers right in the app with your ChatGPT plan" and copy the command. Run it in Terminal (Mac) or Command Prompt (Windows).
3. Press "Continue with ChatGPT" in the page that opens.

The command includes the version number, because `npx` keeps using its saved copy of an address. To update, copy the command from the website again.

Translations count toward your ChatGPT plan's limits. You can see usage, set a limit for this app or disconnect it in [ChatGPT settings](https://chatgpt.com/settings/usage). Which plans are eligible is up to OpenAI.

The website can't offer the sign-in button because OpenAI only allows plan sign-in for open-source apps that run on your own computer. Hosted sites need [OpenAI's approval](https://openai.com/form/sign-in-with-chatgpt-interest/).

## Privacy

- Wife Decoder doesn't save or track messages. They go to OpenAI to be answered, under [OpenAI's policies](https://openai.com/policies/). Messages you paste into ChatGPT also show up in your chat history there.
- The local app only accepts connections from your own computer. Your sign-in is stored in `%APPDATA%\wife-decoder` on Windows or `~/.config/wife-decoder` elsewhere. Anyone who can read that file can use your plan, so sign out on a shared computer.
- You're sharing someone else's words too. Leave out anything she wouldn't want shared.

## Changing it

```bash
npm install
npm start      # build and run the local app
npm run build  # build the page into dist
npm test       # after a build; needs Chrome, but no ChatGPT account
```

- `src/prompts.js`: the instructions given to ChatGPT. Change these if you want different advice.
- `src/`: the page, shared by the website and the local app.
- `server/`: the local app's server and [ChatGPT sign-in](https://developers.openai.com/siwc/token-sharing-open-source).

If you fork this, pushing to `main` deploys to GitHub Pages once you set Settings → Pages → Source to "GitHub Actions". Change the `app.tgz` address in `index.html` to your own. Raise the version with each change (`npm version patch`), or people who already have the local app won't get it.

## License

[MIT](LICENSE)
