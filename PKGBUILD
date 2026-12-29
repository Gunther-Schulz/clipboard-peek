# Maintainer: Gunther Schulz <https://github.com/Gunther-Schulz>
pkgname=gnome-shell-extension-clipboard-peek
_uuid=clipboard-peek@gunther-schulz.github.io
pkgver=0.1.0
pkgrel=1
pkgdesc="GNOME Shell extension: see what is in the clipboard right now (text, image, files) behind a top-bar icon, clear it, bring back the last entries"
arch=('any')
url="https://github.com/Gunther-Schulz/clipboard-peek"
license=('GPL-2.0-or-later')
# metadata.json declares shell-version 51 only; GNOME refuses other versions.
depends=('gnome-shell>=1:51' 'gnome-shell<1:52')
makedepends=('glib2')
checkdepends=('gjs')
source=("https://github.com/Gunther-Schulz/clipboard-peek/archive/refs/tags/v${pkgver}.tar.gz")
sha256sums=('031f13655b0b04359c6db371112b4cd8ad8ba4e32f75f59d81faf454463339fe')

check() {
  cd "$srcdir/clipboard-peek-${pkgver}"
  gjs -m tests/test-content.js
}

package() {
  cd "$srcdir/clipboard-peek-${pkgver}"
  install -Dm644 extension/metadata.json extension/extension.js extension/content.js \
    extension/history.js extension/stylesheet.css \
    -t "$pkgdir/usr/share/gnome-shell/extensions/${_uuid}/"
  install -Dm644 extension/schemas/*.gschema.xml \
    -t "$pkgdir/usr/share/gnome-shell/extensions/${_uuid}/schemas/"
  glib-compile-schemas --strict "$pkgdir/usr/share/gnome-shell/extensions/${_uuid}/schemas"
  install -Dm644 README.md -t "$pkgdir/usr/share/doc/$pkgname/"
  install -Dm644 LICENSE -t "$pkgdir/usr/share/licenses/$pkgname/"
}
