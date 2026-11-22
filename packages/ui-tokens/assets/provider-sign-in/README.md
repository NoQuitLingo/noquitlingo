# Provider sign-in assets

These assets are for the Google and Apple sign-in buttons only. They are neither product icons nor color/typography tokens.

- `brandColors.ts`: the fixed light and dark provider button palettes, shared by Web and Mobile. Application components should use semantic tokens instead.
- `google.png`: the unmodified multicolor G supplied by Google’s [Sign in with Google branding guidance](https://developers.google.com/identity/branding-guidelines). Do not recolor or distort it.
- `GoogleSans.ttf`: the Google Sans Medium Latin subset from Google Fonts. See the [Open Font License](GoogleSans-OFL.txt). Other scripts can fall back to the platform font.
- `apple-on-black.png` and `apple-on-white.png`: the white-on-black and black-on-white marks returned by Apple’s [Sign in with Apple button image API](https://developer.apple.com/documentation/signinwithapple/displaying-sign-in-with-apple-buttons-on-the-web), requested with `type=logo-only`. Keep the mark paired with its matching background. iOS uses the system button rather than rendering these files.
