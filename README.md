# ShiruStore

<p align="center">
  <img src="assets/shirustore.png" alt="ShiruStore" width="160" />
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-v0.2.0-purple" />
</p>

A [Datacat](https://datacat.run) character store for [Lumiverse](https://github.com/prolix-oc/Lumiverse). Browse, swipe, and import cards without leaving the app. Made mobile first, optimized for desktop as well.

## What it does

### Discover

Open ShiruStore and land on feeds: Fresh, Popular, Top rated. Scroll those to see what is new or what is doing well. If you have saved cards before, a "more like your saves" rail shows up. Follow creators and you get a followed-creators rail too.

<p align="center">
  <img src="assets/screenshots/discover.png" alt="Discover feeds and recommendation rails" width="420" />
</p>

### Browse and Hunt

Need something specific? Switch to Browse. Search the catalog as a grid, or flip to Hunt and swipe through cards. Filters let you cut by finish score, sort, tags (include or exclude), and "only people I follow." Save a filter set as a preset if you reuse it. There is a Creators tab for name or `@handle` lookup when you want to find creators.

<p align="center">
  <img src="assets/screenshots/browse.png" alt="Browse catalog grid with filters" width="260" />
  <img src="assets/screenshots/hunt.png" alt="Hunt swipe mode" width="260" />
  <img src="assets/screenshots/creators.png" alt="Creators browse tab" width="260" />
</p>

### Import and Chat

Like a card? Import pulls the card, avatar, and lorebook (when Datacat has one) into your Lumiverse library in one tap. After import you can hit Chat to open or create a conversation with them. Cards you already imported stay out of Discover, Browse, and Hunt so you are not staring at duplicates.

<p align="center">
  <img src="assets/screenshots/detail.png" alt="Character detail sheet with import" width="420" />
</p>

### Shelf and Library

Shelf is where your collections live, plus the creators you follow. Library is everything you imported here: open again, or remove (drops the ShiruStore entry and deletes the Lumiverse character).

<p align="center">
  <img src="assets/screenshots/shelf.png" alt="Shelf collections and followed creators" width="320" />
  <img src="assets/screenshots/library.png" alt="Library of imported characters" width="320" />
</p>

### Datacat account

Linking is optional. Tap **Link** in the nav to connect your Datacat account and keep your Shelf in sync across devices. Browsing and importing work the same without it.

<p align="center">
  <img src="assets/screenshots/account_unlinked.png" alt="Datacat account page before linking" width="320" />
  <img src="assets/screenshots/account_linked.png" alt="Datacat account page with sync health" width="320" />
</p>

Everything is opt in:

- **Sync follows** is one switch on the account page. When on, creators you follow here and on Datacat become one list.
- **Collections** stay local until you turn on **Sync with Datacat** on that collection, or when you create it. Published collections are visible to everyone on Datacat.
- If a local and a Datacat collection share a name, ShiruStore asks whether to merge them or keep both.
- Deleting a synced collection asks whether to delete it on Datacat too, or only remove the copy here.

<p align="center">
  <img src="assets/screenshots/toggle_sync.png" alt="Sync with Datacat toggle on a collection" width="480" />
</p>

ShiruStore polls Datacat regularly. **Sync now** forces a refresh. **Disconnect Datacat** removes the link; your local Shelf stays.

## Install

In Lumiverse, go to **Settings → Extensions → Install from Git** and paste:

```
https://github.com/shirunick/lumi-shirustore
```

It asks for two permissions: `characters` to import cards, and `cors_proxy` to reach Datacat.

Your first import may open a Datacat security check. If your browser blocks it, allow pop-ups for Lumiverse.

## Good to know

- Without a linked Datacat account, follows and collections stay local and still sync across your Lumiverse devices.
- Excluding tags often works better than including them, because a lot of cards skip obvious tags.
- Pairs well with [LumiLens](https://github.com/shirunick/lumilens). Turn on **Warm on create** in LumiLens and Ari will write pitches and Tinder blurbs in the background as you import cards here.

## License

[MIT](LICENSE).
