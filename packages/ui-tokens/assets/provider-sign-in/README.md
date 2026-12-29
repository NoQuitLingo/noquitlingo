# Provider sign-in assets

These assets are for the Google and Apple sign-in buttons only. They are neither product icons nor color/typography tokens.

- `brandColors.ts`: provider palettes. Web uses the full colorways. Mobile uses the provider label colors on the same themed surface as email and account creation.
- `google.png`: the unmodified multicolor G supplied by Google’s [Sign in with Google branding guidance](https://developers.google.com/identity/branding-guidelines). Do not recolor or distort it.
- `GoogleSans.ttf`: the Google Sans Medium Latin subset from Google Fonts. See the [Open Font License](GoogleSans-OFL.txt). Other scripts can fall back to the platform font.
- `apple-on-black.png` and `apple-on-white.png`: the white-on-black and black-on-white marks returned by Apple’s [Sign in with Apple button image API](https://developer.apple.com/documentation/signinwithapple/displaying-sign-in-with-apple-buttons-on-the-web), requested with `type=logo-only` for Web and Android.
- `apple-44pt-on-black.png` and `apple-44pt-on-white.png`: unmodified 3× PNGs from Apple’s [embeddable button image endpoint](https://developer.apple.com/documentation/signinwithapplerestapi/get-a-sign-in-with-apple-button-that-contains-just-the-apple-logo.), `appleid.cdn-apple.com/appleid/button/logo` with `size=44`, `border=false`, `border_radius=0`, `scale=3`, and `color=black` or `color=white`. Keep opaque marks paired with their matching backgrounds.
- `apple-44pt-white-transparent.png` (iOS) and `apple-white-transparent.png` (Android): Mobile dark-mode versions of the corresponding `*-on-black.png` files. The source is opaque grayscale; use white RGB and the original grayscale channel as alpha, without resizing or cropping. Compositing over black must reproduce the source pixel for pixel. This keeps the full padding without painting a black tile over the button surface.
