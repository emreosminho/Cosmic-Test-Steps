# Test senaryoları

Ortam:
Tarayıcı / Sistem:
Test Verisi:

## TC-001 — Geçerli bilgilerle kayıt oluşturma

### Test adımları
1. Kayıt oluşturma ekranını aç.
2. Zorunlu alanlara geçerli test verilerini gir.
3. Kaydet düğmesine bas.

### Beklenen sonuç
- Kayıt başarıyla oluşturulur.
- Oluşturulan kayıt listede görünür.

## TC-002 — Zorunlu alan boş bırakıldığında doğrulama

### Test adımları
1. Zorunlu bir alanı boş bırak.
2. Diğer alanları geçerli test verileriyle doldur.
3. Kaydet düğmesine bas.

### Beklenen sonuç
- Boş alan için doğrulama mesajı gösterilir.
- Kayıt oluşturulmaz.

### İlgili Bug

## Netleştirilecek bilgiler
- Hangi alanlar zorunludur?
- Başarılı kayıt sonrasında beklenen bildirim metni nedir?
