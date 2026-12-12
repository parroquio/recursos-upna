import 'dart:async';

import 'package:flutter/material.dart';

import '../i18n/app_i18n.dart';
import '../models/models.dart';
import '../services/android_updater.dart';
import '../services/notifications_service.dart';
import '../services/rust_bridge.dart';

class AppState extends ChangeNotifier {
  final AppI18n i18n = AppI18n();
  final AndroidUpdater updater = AndroidUpdater();

  bool loading = true;
  bool loggedIn = false;
  bool passwordExpired = false;
  UserSettings? settings;
  List<LanguageItem> languages = [];
  List<Subject> allSubjects = [];
  List<Subject> enrolledSubjects = [];
  int mailUnreadCount = 0;
  int announcementsUnreadCount = 0;
  int assignmentsPendingCount = 0;
  int mailRevision = 0;
  int announcementsRevision = 0;
  int assignmentsRevision = 0;

  Timer? _mailPollTimer;

  ThemeMode get themeMode {
    switch (settings?.theme) {
      case 'dark':
        return ThemeMode.dark;
      case 'light':
        return ThemeMode.light;
      default:
        return ThemeMode.system;
    }
  }

  Future<void> init() async {
    await i18n.loadSaved();
    i18n.addListener(notifyListeners);
    updater.addListener(notifyListeners);
    try {
      await RustBridge.ensureInitialized();
      final session = await RustBridge.invoke('get_session_state') as Map<String, dynamic>;
      final rawSettings = session['settings'] as Map<String, dynamic>?;
      settings = rawSettings != null ? UserSettings.fromJson(rawSettings) : null;
      if (settings != null) {
        await i18n.setLang(settings!.uiLanguage, persist: true);
      }
      loggedIn = session['logged_in'] == true;
      if (loggedIn) {
        await refreshCatalogData();
        unawaited(syncSubjects(force: true));
        _startForegroundMailPolling();
        unawaited(_verifyCredentialsOnStartup());
      }
      updater.checkAndDownload(force: true);
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  Future<void> _verifyCredentialsOnStartup() async {
    try {
      final res = await RustBridge.invoke('verify_stored_credentials') as Map<String, dynamic>;
      if (res['status'] == 'invalid_credentials') {
        passwordExpired = true;
        notifyListeners();
      }
    } catch (_) {}
  }

  Future<void> login(String username, String password) async {
    final res = await RustBridge.invoke('login', {
      'username': username,
      'password': password,
      'keep_session': true,
      'verify_connection': true,
      'ui_language': i18n.lang,
    }) as Map<String, dynamic>;
    settings = UserSettings.fromJson(res);
    loggedIn = true;
    passwordExpired = false;
    await refreshCatalogData();
    unawaited(syncSubjects(force: true));
    _startForegroundMailPolling();
    unawaited(RustBridge.invoke('mail_sync_all').catchError((_) => null));
    notifyListeners();
  }

  Future<void> updateExpiredPassword(String newPassword) async {
    await RustBridge.invoke('update_session_password', {'password': newPassword});
    passwordExpired = false;
    unawaited(RustBridge.invoke('mail_sync_all').catchError((_) => null));
    notifyListeners();
  }

  Future<void> logout({bool clearSaved = false}) async {
    _mailPollTimer?.cancel();
    _mailPollTimer = null;
    await RustBridge.invoke('logout', {'clear_saved': clearSaved});
    loggedIn = false;
    passwordExpired = false;
    mailUnreadCount = 0;
    announcementsUnreadCount = 0;
    assignmentsPendingCount = 0;
    notifyListeners();
  }

  DateTime? _lastSubjectsSyncAt;
  bool _subjectsSyncing = false;

  Future<void> syncSubjects({bool force = false}) async {
    if (!loggedIn || _subjectsSyncing) return;
    if (!force &&
        _lastSubjectsSyncAt != null &&
        DateTime.now().difference(_lastSubjectsSyncAt!) < const Duration(minutes: 5)) {
      return;
    }
    _subjectsSyncing = true;
    try {
      final raw = await RustBridge.invoke('sync_subjects') as List;
      _lastSubjectsSyncAt = DateTime.now();
      allSubjects = raw.map((e) => Subject.fromJson(e as Map<String, dynamic>)).toList();
      enrolledSubjects = allSubjects.where((s) => s.isEnrolled && !s.isHidden).toList();
      notifyListeners();
    } catch (_) {
      // Keep cached subjects on transient network failure
    } finally {
      _subjectsSyncing = false;
    }
  }

  Future<void> updateSubjectPreferences(List<Map<String, dynamic>> prefs) async {
    final raw = await RustBridge.invoke('update_subject_preferences', {'prefs': prefs}) as List;
    allSubjects = raw.map((e) => Subject.fromJson(e as Map<String, dynamic>)).toList();
    enrolledSubjects = allSubjects.where((s) => s.isEnrolled && !s.isHidden).toList();
    notifyListeners();
  }

  Future<void> refreshCatalogData() async {
    final results = await Future.wait([
      RustBridge.invoke('list_languages'),
      RustBridge.invoke('list_subjects', {'only_enrolled': false}),
    ]);
    languages = (results[0] as List)
        .map((e) => LanguageItem.fromJson(e as Map<String, dynamic>))
        .toList();
    allSubjects = (results[1] as List)
        .map((e) => Subject.fromJson(e as Map<String, dynamic>))
        .toList();
    enrolledSubjects = allSubjects.where((s) => s.isEnrolled && !s.isHidden).toList();
    notifyListeners();
  }

  Future<void> setSubjectEnrolled(int id, bool enrolled) async {
    await RustBridge.invoke('set_subject_enrolled', {'id': id, 'enrolled': enrolled});
    await refreshCatalogData();
  }

  Future<void> saveSettings(UserSettings next, {String? newPassword}) async {
    final updatedJson = await RustBridge.invoke('save_settings', {
      'settings': next.toJson(),
      'new_password': newPassword,
    }) as Map<String, dynamic>;
    settings = UserSettings.fromJson(updatedJson);
    await i18n.setLang(settings!.uiLanguage, persist: true);
    notifyListeners();
  }

  Future<void> setLanguage(String lang) async {
    await i18n.setLang(lang, persist: true);
    if (settings != null) {
      settings = settings!.copyWith(uiLanguage: i18n.lang);
      unawaited(RustBridge.invoke('set_app_language', {'lang': i18n.lang}).catchError((_) => null));
    }
    notifyListeners();
  }

  void setMailUnreadCount(int count) {
    if (mailUnreadCount == count) return;
    mailUnreadCount = count;
    notifyListeners();
  }

  void setAnnouncementsUnreadCount(int count) {
    if (announcementsUnreadCount == count) return;
    announcementsUnreadCount = count;
    notifyListeners();
  }

  void setAssignmentsPendingCount(int count) {
    if (assignmentsPendingCount == count) return;
    assignmentsPendingCount = count;
    notifyListeners();
  }

  void _startForegroundMailPolling() {
    _mailPollTimer?.cancel();
    Future<void> check() async {
      if (!loggedIn) return;
      try {
        final res = await RustBridge.invoke('mail_check_new') as Map<String, dynamic>;
        final unread = (res['unread_count'] ?? 0) as int;
        final newCount = (res['new_count'] ?? 0) as int;
        setMailUnreadCount(unread);
        if (newCount > 0) {
          mailRevision++;
          notifyListeners();
        }
        if (newCount > 0 && (settings?.notifications ?? true) && (settings?.notifMail ?? true)) {
          if (newCount == 1) {
            final uid = res['latest_uid'];
            await NotificationsService.show(
              title: i18n.t('mail.notifSingleTitle', {'subject': res['latest_subject'] ?? ''}),
              body: i18n.t('mail.notifSingleBody', {'from': res['latest_from'] ?? ''}),
              payload: uid != null ? 'mail:$uid' : 'mail',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('mail.notifMultiTitle'),
              body: i18n.t('mail.notifMultiBody', {'count': newCount}),
              payload: 'mail',
            );
          }
        }
      } catch (_) {}

      try {
        final annRes = await RustBridge.invoke('announcements_check_new') as Map<String, dynamic>;
        final annUnread = (annRes['unread_count'] ?? 0) as int;
        final newAnn = (annRes['new_count'] ?? 0) as int;
        setAnnouncementsUnreadCount(annUnread);
        if (newAnn > 0) {
          announcementsRevision++;
          notifyListeners();
        }
        if (newAnn > 0 && (settings?.notifications ?? true) && (settings?.notifAnnouncements ?? true)) {
          if (newAnn == 1) {
            final latestId = annRes['latest_id'] as String?;
            await NotificationsService.show(
              title: i18n.t('announcements.notifSingleTitle', {'site': annRes['latest_site_title'] ?? ''}),
              body: i18n.t('announcements.notifSingleBody', {'title': annRes['latest_title'] ?? ''}),
              payload: (latestId != null && latestId.isNotEmpty) ? 'announcement:$latestId' : 'announcements',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('announcements.notifMultiTitle'),
              body: i18n.t('announcements.notifMultiBody', {'count': newAnn}),
              payload: 'announcements',
            );
          }
        }
      } catch (_) {}

      try {
        final assRes = await RustBridge.invoke('assignments_check_new') as Map<String, dynamic>;
        final assPending = (assRes['pending_count'] ?? 0) as int;
        final newAss = (assRes['new_count'] ?? 0) as int;
        setAssignmentsPendingCount(assPending);
        if (newAss > 0) {
          assignmentsRevision++;
          notifyListeners();
        }
        if (newAss > 0 && (settings?.notifications ?? true) && (settings?.notifAssignments ?? true)) {
          if (newAss == 1) {
            final latestId = assRes['latest_id'] as String?;
            await NotificationsService.show(
              title: i18n.t('assignments.notifSingleTitle', {'site': assRes['latest_site_title'] ?? ''}),
              body: i18n.t('assignments.notifSingleBody', {'title': assRes['latest_title'] ?? ''}),
              payload: (latestId != null && latestId.isNotEmpty) ? 'assignment:$latestId' : 'assignments',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('assignments.notifMultiTitle'),
              body: i18n.t('assignments.notifMultiBody', {'count': newAss}),
              payload: 'assignments',
            );
          }
        }
        final dueSoon = (assRes['due_soon_count'] ?? 0) as int;
        if (dueSoon > 0 && (settings?.notifications ?? true) && (settings?.notifDueSoon ?? true)) {
          if (dueSoon == 1) {
            final dueId = assRes['due_soon_latest_id'] as String?;
            await NotificationsService.show(
              title: i18n.t('assignments.dueSoonSingleTitle', {'site': assRes['due_soon_latest_site_title'] ?? ''}),
              body: i18n.t('assignments.dueSoonSingleBody', {'title': assRes['due_soon_latest_title'] ?? ''}),
              payload: (dueId != null && dueId.isNotEmpty) ? 'assignment:$dueId' : 'assignments',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('assignments.dueSoonMultiTitle'),
              body: i18n.t('assignments.dueSoonMultiBody', {'count': dueSoon}),
              payload: 'assignments',
            );
          }
        }
      } catch (_) {}

      try {
        final imRes = await RustBridge.invoke('internal_mail_check_new') as Map<String, dynamic>;
        final newIm = (imRes['new_count'] ?? 0) as int;
        if (newIm > 0 && (settings?.notifications ?? true) && (settings?.notifInternalMail ?? true)) {
          final subId = imRes['latest_subject_id'];
          final folderUuid = (imRes['latest_folder_uuid'] ?? '') as String;
          final msgId = imRes['latest_message_id'];
          if (newIm == 1) {
            final rawTitle = ((imRes['latest_title'] ?? '') as String).trim();
            await NotificationsService.show(
              title: i18n.t('internalMail.notifSingleTitle', {'subject': imRes['latest_subject_name'] ?? ''}),
              body: i18n.t('internalMail.notifSingleBody', {
                'title': rawTitle.isEmpty ? i18n.t('internalMail.noSubject') : rawTitle,
                'from': imRes['latest_from'] ?? '',
              }),
              payload: subId != null ? 'internal_mail:$subId:$folderUuid:${msgId ?? ''}' : 'files',
            );
          } else {
            await NotificationsService.show(
              title: i18n.t('internalMail.notifMultiTitle'),
              body: i18n.t('internalMail.notifMultiBody', {'count': newIm}),
              payload: subId != null ? 'internal_mail:$subId:$folderUuid:' : 'files',
            );
          }
        }
      } catch (_) {}
    }

    Future.delayed(const Duration(seconds: 6), check);
    _mailPollTimer = Timer.periodic(const Duration(seconds: 90), (_) => check());
  }

  @override
  void dispose() {
    _mailPollTimer?.cancel();
    i18n.removeListener(notifyListeners);
    updater.removeListener(notifyListeners);
    super.dispose();
  }
}
