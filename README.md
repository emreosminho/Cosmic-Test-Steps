# QA Test Steps Manager

Manuel web testlerinde ekran görüntüsü, video ve adım açıklaması toplayan Chrome eklentisi. Test senaryolarını yönetir, Word raporu indirir ve sonuç özetini Jira Cloud'a yorum olarak gönderir.

Kurulum için yalnızca Chrome yeterlidir. Node.js, derleme adımı, sunucu veya ayrı bir hesap gerekmez.

## Gereksinimler

- Google Chrome 116 veya üzeri (macOS, Windows veya Linux)
- Jira'ya yorum göndermek için aynı Chrome profilinde açık bir Jira Cloud oturumu (isteğe bağlı)

## Kurulum

1. Bu sayfada **Code → Download ZIP** ile dosyaları indirip ZIP'i açın. Git kullanıyorsanız:

   ```bash
   git clone https://github.com/emreosminho/Cosmic-Test-Steps.git
   ```

2. Klasörü kalıcı bir yere koyun. Chrome eklentiyi bu klasörden çalıştırır; klasörü silerseniz veya taşırsanız eklenti çalışmaz.
3. Chrome'da `chrome://extensions` adresini açın.
4. Sağ üstten **Geliştirici modu**nu açın.
5. **Paketlenmemiş öğe yükle**'ye basıp içinde `manifest.json` bulunan klasörü seçin.
6. Eklentiyi araç çubuğuna sabitleyin ve test edeceğiniz sayfayı yenileyin.

## Kullanım

1. Test sayfasında eklenti simgesine tıklayın; panel sağda açılır.
2. İsterseniz **Senaryolar** sekmesinde **MD içeri aktar** veya **+ Senaryo** ile senaryo ekleyin. Dosya biçimi için **Şablon indir**'i kullanın.
3. **Ekran görüntüleri** sekmesinde bir adım seçip görüntü alın ve açıklamasını yazın.
4. Senaryo kartının başlığından sonucu seçin: Geçti, Kaldı veya Bloke.
5. **Diğer → İndir** ile Word raporunu alın. **Yorum yaz** ile sonuç özetini Jira'ya gönderin.

Yanlışlıkla sildiğiniz adım veya fotoğrafı 8 saniye içinde **Geri al** ile döndürebilirsiniz.

## Kısayollar

| İşlem | macOS | Windows / Linux |
|---|---|---|
| Tam ekran görüntüsü | ⌘⇧S | Ctrl+Shift+S |
| Alan görüntüsü | ⌘⇧X | Ctrl+Shift+X |
| Video başlat / durdur | ⌘⇧9 | Ctrl+Shift+9 |

Kısayol çalışmazsa `chrome://extensions/shortcuts` sayfasından kontrol edin.

## Güncelleme

1. Yeni dosyaları aynı klasörün üzerine kopyalayın veya `git pull` çalıştırın.
2. `chrome://extensions` sayfasında eklentinin yenile düğmesine basın.
3. Açık test sayfalarını yenileyin.

Eklentiyi kaldırmadan güncellerseniz kayıtlarınız korunur.

## Verileriniz

- Senaryolar, görüntüler ve videolar yalnızca kullandığınız Chrome profilinde saklanır. Başka bir bilgisayara otomatik taşınmaz; eklentiyi kaldırmak bu kayıtları siler.
- Jira'ya yalnızca siz **Jira'ya gönder**'e bastığınızda yorum gönderilir. Şifre veya anahtar saklanmaz.

## Sorun giderme

- **Panel açılmıyor:** Sayfayı yenileyin. `chrome://` sayfalarında ve Chrome Web Mağazası'nda eklentiler çalışmaz.
- **"Uzantı yeniden yüklendi" uyarısı:** Test sekmesini yenileyip paneli tekrar açın.
- **Jira'ya gönderilemiyor:** Aynı Chrome profilinde Jira'ya giriş yapın ve bir Jira sekmesini açık tutun.
