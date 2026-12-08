import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services/haptics.dart';
import '../services/notifications_service.dart';
import '../state/app_state.dart';
import 'announcements_screen.dart';
import 'assignments_screen.dart';
import 'catalog_screen.dart';
import 'files_screen.dart';
import 'mail_screen.dart';
import 'misitio_screen.dart';
import 'settings_screen.dart';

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

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.appState.addListener(_onStateChanged);
    NotificationsService.setOnTapHandler((payload) {
      if (!mounted) return;
      if (payload == 'announcements' || payload.startsWith('announcement:')) {
        setState(() => _index = 2);
      } else if (payload == 'assignments' || payload.startsWith('assignment:')) {
        setState(() => _index = 3);
      } else if (payload == 'mail') {
        setState(() => _index = 5);
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkPasswordExpired();
      _maybePromptBatteryOptimization();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      widget.appState.updater.checkAndDownload();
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
      FilesScreen(
        appState: widget.appState,
        onGoToCatalog: () {
          Haptics.selection();
          setState(() => _index = 4);
        },
      ),
      MiSitioScreen(appState: widget.appState),
      AnnouncementsScreen(appState: widget.appState),
      AssignmentsScreen(appState: widget.appState),
      CatalogScreen(appState: widget.appState),
      MailScreen(appState: widget.appState),
      SettingsScreen(appState: widget.appState),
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
      bottomNavigationBar: NavigationBar(
        labelBehavior: NavigationDestinationLabelBehavior.onlyShowSelected,
        selectedIndex: _index,
        onDestinationSelected: (i) {
          Haptics.selection();
          setState(() => _index = i);
        },
        destinations: [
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
            icon: const Icon(Icons.menu_book_outlined),
            selectedIcon: const Icon(Icons.menu_book),
            label: i18n.t('nav.catalog'),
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
          NavigationDestination(
            icon: const Icon(Icons.settings_outlined),
            selectedIcon: const Icon(Icons.settings),
            label: i18n.t('nav.settings'),
          ),
        ],
      ),
    );
  }
}
