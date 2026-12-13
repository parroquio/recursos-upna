import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services/haptics.dart';
import '../services/notifications_service.dart';
import '../state/app_state.dart';
import 'announcements_screen.dart';
import 'assignments_screen.dart';
import 'files_screen.dart';
import 'internal_mail_screen.dart';
import 'mail_screen.dart';
import 'misitio_screen.dart';
import 'schedule_screen.dart';

class HomeShell extends StatefulWidget {
  final AppState appState;
  const HomeShell({super.key, required this.appState});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  int _index = 0;
  bool _passwordDialogShown = false;
  bool _batteryPromptChecked = false;
  final GlobalKey<ScheduleScreenState> _scheduleKey = GlobalKey<ScheduleScreenState>();
  final GlobalKey<AnnouncementsScreenState> _announcementsKey = GlobalKey<AnnouncementsScreenState>();
  final GlobalKey<AssignmentsScreenState> _assignmentsKey = GlobalKey<AssignmentsScreenState>();
  final GlobalKey<MailScreenState> _mailKey = GlobalKey<MailScreenState>();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.appState.addListener(_onStateChanged);
    NotificationsService.setOnTapHandler(_onNotificationTap);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkPasswordExpired();
      _maybePromptBatteryOptimization();
    });
  }

  void _onNotificationTap(String payload) {
    if (!mounted) return;
    // Defer if called synchronously from initState before the first frame mounts child keys.
    if (_mailKey.currentState == null &&
        _announcementsKey.currentState == null &&
        _assignmentsKey.currentState == null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _handleNotificationPayload(payload));
      return;
    }
    _handleNotificationPayload(payload);
  }

  void _handleNotificationPayload(String payload) {
    if (!mounted) return;
    Navigator.of(context).popUntil((route) => route.isFirst);

    if (payload == 'announcements' || payload.startsWith('announcement:')) {
      final id = payload.startsWith('announcement:')
          ? payload.substring('announcement:'.length)
          : null;
      setState(() => _index = 3);
      _announcementsKey.currentState?.handleNotificationOpen(announcementId: id);
    } else if (payload == 'assignments' || payload.startsWith('assignment:')) {
      final id = payload.startsWith('assignment:')
          ? payload.substring('assignment:'.length)
          : null;
      setState(() => _index = 4);
      _assignmentsKey.currentState?.handleNotificationOpen(assignmentId: id);
    } else if (payload == 'mail' || payload.startsWith('mail:')) {
      final uid = payload.startsWith('mail:')
          ? int.tryParse(payload.substring('mail:'.length))
          : null;
      setState(() => _index = 5);
      _mailKey.currentState?.handleNotificationOpen(uid: uid);
    } else if (payload.startsWith('internal_mail:')) {
      final parts = payload.split(':');
      final subId = parts.length >= 2 ? int.tryParse(parts[1]) : null;
      final folderUuid = parts.length >= 3 && parts[2].isNotEmpty ? parts[2] : null;
      final msgId = parts.length >= 4 && parts[3].isNotEmpty ? int.tryParse(parts[3]) : null;
      if (subId != null) {
        final sub = widget.appState.enrolledSubjects.where((s) => s.id == subId).firstOrNull ??
            widget.appState.allSubjects.where((s) => s.id == subId).firstOrNull;
        setState(() => _index = 1);
        Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => InternalMailScreen(
              appState: widget.appState,
              subjectId: subId,
              subjectName: sub?.name ?? widget.appState.i18n.t('internalMail.title'),
              initialFolderUuid: folderUuid,
              initialMessageId: msgId,
            ),
          ),
        );
      }
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      widget.appState.updater.checkAndDownload();
      widget.appState.syncSubjects();
      _scheduleKey.currentState?.reloadFromCache();
      _mailKey.currentState?.reloadFromCache();
      _announcementsKey.currentState?.reloadFromCache();
      _assignmentsKey.currentState?.reloadFromCache();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.appState.removeListener(_onStateChanged);
    super.dispose();
  }

  void _onStateChanged() {
    if (mounted) {
      setState(() {});
      _checkPasswordExpired();
    }
  }

  Future<void> _maybePromptBatteryOptimization() async {
    if (_batteryPromptChecked || !mounted) return;
    _batteryPromptChecked = true;
    final settings = widget.appState.settings;
    if (settings != null && !settings.notifications) return;

    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool('battery_opt_prompt_shown') == true) return;

    final ignoring = await NotificationsService.isIgnoringBatteryOptimizations();
    if (ignoring || !mounted) return;

    await prefs.setBool('battery_opt_prompt_shown', true);
    if (!mounted) return;

    final i18n = widget.appState.i18n;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: const Icon(Icons.battery_saver_outlined),
        title: Text(i18n.t('settings.batteryDialogTitle')),
        content: Text(i18n.t('settings.batteryDialogBody')),
        actions: [
          TextButton(
            onPressed: () {
              Haptics.light();
              Navigator.of(ctx).pop();
            },
            child: Text(i18n.t('settings.batteryLater')),
          ),
          FilledButton(
            onPressed: () {
              Haptics.medium();
              Navigator.of(ctx).pop();
              NotificationsService.openBatteryOptimizationSettings();
            },
            child: Text(i18n.t('settings.batteryOpenBtn')),
          ),
        ],
      ),
    );
  }

  void _checkPasswordExpired() {
    if (!widget.appState.passwordExpired || _passwordDialogShown || !mounted) return;
    _passwordDialogShown = true;
    final i18n = widget.appState.i18n;
    final passCtrl = TextEditingController();
    String? error;
    bool verifying = false;

    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: Text(i18n.t('auth.passwordExpiredTitle')),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(i18n.t('auth.passwordExpiredSubtitle'), style: Theme.of(ctx).textTheme.bodySmall),
              const SizedBox(height: 12),
              TextField(
                readOnly: true,
                controller: TextEditingController(text: widget.appState.settings?.username ?? ''),
                decoration: InputDecoration(
                  labelText: i18n.t('login.usernameLabel'),
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: passCtrl,
                obscureText: true,
                autofocus: true,
                decoration: InputDecoration(
                  labelText: i18n.t('auth.newPasswordLabel'),
                  border: const OutlineInputBorder(),
                ),
              ),
              if (error != null) ...[
                const SizedBox(height: 10),
                Text(error!, style: const TextStyle(color: Colors.redAccent, fontSize: 12.5)),
              ],
            ],
          ),
          actions: [
            TextButton(
              onPressed: verifying
                  ? null
                  : () {
                      Haptics.light();
                      Navigator.of(ctx).pop();
                      _passwordDialogShown = false;
                      widget.appState.logout();
                    },
              child: Text(i18n.t('settings.logout')),
            ),
            FilledButton(
              onPressed: verifying
                  ? null
                  : () async {
                      Haptics.medium();
                      setDialogState(() {
                        verifying = true;
                        error = null;
                      });
                      try {
                        await widget.appState.updateExpiredPassword(passCtrl.text);
                        if (ctx.mounted) Navigator.of(ctx).pop();
                        _passwordDialogShown = false;
                        if (mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text(i18n.t('settings.passwordUpdated'))),
                          );
                        }
                      } catch (e) {
                        setDialogState(() {
                          verifying = false;
                          error = e.toString().replaceFirst('Exception: ', '');
                        });
                      }
                    },
              child: Text(verifying ? i18n.t('auth.verifying') : i18n.t('auth.updatePasswordBtn')),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final unread = widget.appState.mailUnreadCount;
    final annUnread = widget.appState.announcementsUnreadCount;
    final assPending = widget.appState.assignmentsPendingCount;
    final updater = widget.appState.updater;
    final showUpdateBanner =
        updater.state == 'ready' && updater.availableVersion != null && !updater.bannerDismissed;

    final pages = [
      ScheduleScreen(key: _scheduleKey, appState: widget.appState),
      FilesScreen(appState: widget.appState),
      MiSitioScreen(appState: widget.appState),
      AnnouncementsScreen(key: _announcementsKey, appState: widget.appState),
      AssignmentsScreen(key: _assignmentsKey, appState: widget.appState),
      MailScreen(key: _mailKey, appState: widget.appState),
    ];

    return Scaffold(
      body: Column(
        children: [
          if (showUpdateBanner)
            Material(
              color: Theme.of(context).colorScheme.primaryContainer,
              child: SafeArea(
                bottom: false,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  child: Row(
                    children: [
                      Icon(Icons.system_update, size: 18, color: Theme.of(context).colorScheme.primary),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          i18n.t('updates.bannerText', {'version': updater.availableVersion}),
                          style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
                        ),
                      ),
                      FilledButton.tonal(
                        onPressed: () async {
                          Haptics.medium();
                          try {
                            await updater.installDownloadedApk();
                          } catch (e) {
                            if (context.mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                              );
                            }
                          }
                        },
                        child: Text(i18n.t('updates.bannerBtn')),
                      ),
                      IconButton(
                        icon: const Icon(Icons.close, size: 18),
                        onPressed: () {
                          Haptics.light();
                          updater.dismissBanner();
                        },
                      ),
                    ],
                  ),
                ),
              ),
            ),
          Expanded(child: IndexedStack(index: _index, children: pages)),
        ],
      ),
      bottomNavigationBar: NavigationBarTheme(
        data: NavigationBarThemeData(
          labelTextStyle: WidgetStateProperty.all(
            const TextStyle(fontSize: 11, fontWeight: FontWeight.w500, overflow: TextOverflow.ellipsis),
          ),
        ),
        child: NavigationBar(
          labelBehavior: NavigationDestinationLabelBehavior.onlyShowSelected,
          selectedIndex: _index,
          onDestinationSelected: (i) {
            Haptics.selection();
            setState(() => _index = i);
          },
          destinations: [
            NavigationDestination(
              icon: const Icon(Icons.calendar_month_outlined),
              selectedIcon: const Icon(Icons.calendar_month),
              label: i18n.t('nav.schedule'),
            ),
            NavigationDestination(
              icon: const Icon(Icons.folder_outlined),
              selectedIcon: const Icon(Icons.folder),
              label: i18n.t('nav.files'),
            ),
            NavigationDestination(
              icon: const Icon(Icons.cloud_outlined),
              selectedIcon: const Icon(Icons.cloud),
              label: i18n.t('nav.misitio'),
            ),
            NavigationDestination(
              icon: Badge(
                isLabelVisible: annUnread > 0,
                label: Text(annUnread > 99 ? '99+' : '$annUnread'),
                child: const Icon(Icons.campaign_outlined),
              ),
              selectedIcon: Badge(
                isLabelVisible: annUnread > 0,
                label: Text(annUnread > 99 ? '99+' : '$annUnread'),
                child: const Icon(Icons.campaign),
              ),
              label: i18n.t('nav.announcements'),
            ),
            NavigationDestination(
              icon: Badge(
                isLabelVisible: assPending > 0,
                label: Text(assPending > 99 ? '99+' : '$assPending'),
                child: const Icon(Icons.assignment_outlined),
              ),
              selectedIcon: Badge(
                isLabelVisible: assPending > 0,
                label: Text(assPending > 99 ? '99+' : '$assPending'),
                child: const Icon(Icons.assignment),
              ),
              label: i18n.t('nav.assignments'),
            ),
            NavigationDestination(
              icon: Badge(
                isLabelVisible: unread > 0,
                label: Text(unread > 99 ? '99+' : '$unread'),
                child: const Icon(Icons.mail_outline),
              ),
              selectedIcon: Badge(
                isLabelVisible: unread > 0,
                label: Text(unread > 99 ? '99+' : '$unread'),
                child: const Icon(Icons.mail),
              ),
              label: i18n.t('nav.mail'),
            ),
          ],
        ),
      ),
    );
  }
}
