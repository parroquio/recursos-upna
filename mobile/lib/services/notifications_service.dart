import 'package:flutter/widgets.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:workmanager/workmanager.dart';

import '../i18n/app_i18n.dart';
import 'rust_bridge.dart';

const String kBgMailCheckTask = 'recursos_upna_mail_check';

@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    try {
      WidgetsFlutterBinding.ensureInitialized();
      await RustBridge.ensureInitialized();
      final session = await RustBridge.invoke('get_session_state') as Map<String, dynamic>;
      if (session['logged_in'] != true) return true;
      final settings = session['settings'] as Map<String, dynamic>?;
      if (settings?['notifications'] == false) return true;

      final i18n = AppI18n();
      await i18n.setLang(settings?['ui_language'] as String? ?? 'es', persist: false);

      final res = await RustBridge.invoke('mail_check_new') as Map<String, dynamic>;
      final newCount = (res['new_count'] ?? 0) as int;
      if (newCount > 0) {
        await NotificationsService.init();
        if (newCount == 1) {
          await NotificationsService.show(
            title: i18n.t('mail.notifSingleTitle', {'subject': res['latest_subject'] ?? ''}),
            body: i18n.t('mail.notifSingleBody', {'from': res['latest_from'] ?? ''}),
          );
        } else {
          await NotificationsService.show(
            title: i18n.t('mail.notifMultiTitle'),
            body: i18n.t('mail.notifMultiBody', {'count': newCount}),
          );
        }
      }
      return true;
    } catch (_) {
      return true;
    }
  });
}

class NotificationsService {
  static final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  static bool _initialized = false;

  static Future<void> init() async {
    if (_initialized) return;
    const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
    const settings = InitializationSettings(android: androidInit);
    await _plugin.initialize(settings);
    await _plugin
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
        ?.requestNotificationsPermission();
    _initialized = true;
  }

  static Future<void> show({required String title, required String body}) async {
    await init();
    const androidDetails = AndroidNotificationDetails(
      'recursos_upna_general',
      'Recursos UPNA',
      channelDescription: 'Descargas y correos nuevos de Recursos UPNA',
      importance: Importance.high,
      priority: Priority.high,
    );
    const details = NotificationDetails(android: androidDetails);
    await _plugin.show(
      DateTime.now().millisecondsSinceEpoch.remainder(100000),
      title,
      body,
      details,
    );
  }

  static Future<void> registerBackgroundMailSync() async {
    await Workmanager().initialize(callbackDispatcher);
    await Workmanager().registerPeriodicTask(
      kBgMailCheckTask,
      kBgMailCheckTask,
      frequency: const Duration(minutes: 15),
      constraints: Constraints(networkType: NetworkType.connected),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.keep,
    );
  }
}
