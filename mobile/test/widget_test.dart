import 'package:flutter_test/flutter_test.dart';
import 'package:recursos_upna_mobile/i18n/app_i18n.dart';
import 'package:recursos_upna_mobile/models/models.dart';
import 'package:recursos_upna_mobile/services/android_updater.dart';

void main() {
  test('detectMailDomain distinguishes student vs staff usernames', () {
    expect(detectMailDomain('garcia.123456'), 'e.unavarra.es');
    expect(detectMailDomain('iglesias.000123@e.unavarra.es'), 'e.unavarra.es');
    expect(detectMailDomain('juan.perez'), 'unavarra.es');
    expect(detectMailDomain('jperez'), 'unavarra.es');
    expect(detectMailDomain('garcia.12345'), 'unavarra.es');
  });

  test('AppI18n switches between es, eu, and en', () async {
    final i18n = AppI18n();
    expect(i18n.t('nav.files'), 'Recursos');
    await i18n.setLang('eu', persist: false);
    expect(i18n.t('nav.files'), 'Baliabideak');
    await i18n.setLang('en', persist: false);
    expect(i18n.t('nav.files'), 'Resources');
  });

  test('AndroidUpdater compares semver versions properly', () {
    expect(AndroidUpdater.isNewer('v2.3.0', '2.2.0'), isTrue);
    expect(AndroidUpdater.isNewer('2.2.1', '2.2.0'), isTrue);
    expect(AndroidUpdater.isNewer('v2.2.0', '2.2.0'), isFalse);
    expect(AndroidUpdater.isNewer('2.1.9', '2.2.0'), isFalse);
  });
}
