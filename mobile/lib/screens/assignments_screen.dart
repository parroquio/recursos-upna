import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:open_filex/open_filex.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../models/models.dart';
import '../services/haptics.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';

class AssignmentsScreen extends StatefulWidget {
  final AppState appState;
  final int? subjectId;
  final String? subjectName;

  const AssignmentsScreen({
    super.key,
    required this.appState,
    this.subjectId,
    this.subjectName,
  });

  @override
  State<AssignmentsScreen> createState() => AssignmentsScreenState();
}

class AssignmentsScreenState extends State<AssignmentsScreen> {
  List<AssignmentItem> _items = [];
  bool _loading = true;
  String? _error;
  String _search = '';
  String? _siteFilter;
  String _statusFilter = 'all';
  int _lastAssignmentsRevision = 0;

  @override
  void initState() {
    super.initState();
    _lastAssignmentsRevision = widget.appState.assignmentsRevision;
    widget.appState.addListener(_onAppStateChanged);
    _load(refresh: false).then((_) => _load(refresh: true));
  }

  @override
  void dispose() {
    widget.appState.removeListener(_onAppStateChanged);
    super.dispose();
  }

  void _onAppStateChanged() {
    if (!mounted) return;
    if (widget.appState.assignmentsRevision != _lastAssignmentsRevision) {
      _lastAssignmentsRevision = widget.appState.assignmentsRevision;
      unawaited(reloadFromCache());
    }
  }

  Future<void> reloadFromCache() async {
    if (!mounted) return;
    await _load(refresh: false);
  }

  Future<void> handleNotificationOpen({String? assignmentId}) async {
    if (!mounted) return;
    await _load(refresh: false);
    if (!mounted) return;

    if (assignmentId != null && assignmentId.isNotEmpty) {
      AssignmentItem? target = _items.where((a) => a.id == assignmentId).firstOrNull;
      if (target == null) {
        await _load(refresh: true);
        if (!mounted) return;
        target = _items.where((a) => a.id == assignmentId).firstOrNull;
      } else {
        unawaited(_load(refresh: true));
      }
      if (target != null && mounted) {
        await _openDetail(target);
      }
    } else {
      unawaited(_load(refresh: true));
    }
  }

  String _statusKey(AssignmentItem item) {
    if (item.submitted) return 'submitted';
    final now = DateTime.now().millisecondsSinceEpoch;
    final pastDue = item.dueTimeMs > 0 ? item.dueTimeMs <= now : item.status != 'OPEN';
    return pastDue ? 'closed' : 'open';
  }

  Color _statusColor(String key, ColorScheme cs) {
    switch (key) {
      case 'submitted':
        return Colors.green;
      case 'open':
        return Colors.amber.shade700;
      default:
        return cs.onSurfaceVariant;
    }
  }

  String _statusLabel(String key) {
    final i18n = widget.appState.i18n;
    switch (key) {
      case 'submitted':
        return i18n.t('assignments.statusSubmitted');
      case 'open':
        return i18n.t('assignments.statusOpen');
      default:
        return i18n.t('assignments.statusClosed');
    }
  }

  Future<void> _load({required bool refresh}) async {
    if (!mounted) return;
    if (_items.isEmpty) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      if (widget.subjectId != null) {
        final res = await RustBridge.invoke('assignments_list_for_subject', {
          'subject_id': widget.subjectId,
          'refresh': refresh,
        }) as Map<String, dynamic>;
        final list = ((res['items'] as List?) ?? const [])
            .map((e) => AssignmentItem.fromJson(e as Map<String, dynamic>))
            .toList();
        if (mounted) {
          setState(() {
            _items = list;
            _loading = false;
            _error = null;
          });
        }
      } else {
        final raw = await RustBridge.invoke('assignments_list', {
          'refresh': refresh,
        }) as List;
        final list = raw
            .map((e) => AssignmentItem.fromJson(e as Map<String, dynamic>))
            .toList();
        final openCount = list.where((a) => _statusKey(a) == 'open').length;
        widget.appState.setAssignmentsPendingCount(openCount);
        if (mounted) {
          setState(() {
            _items = list;
            _loading = false;
            _error = null;
          });
        }
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          if (_items.isEmpty) {
            _error = e.toString().replaceFirst('Exception: ', '');
          }
        });
      }
    }
  }

  String _formatDate(int ms) {
    if (ms <= 0) return '—';
    return DateFormat('dd MMM yyyy · HH:mm').format(DateTime.fromMillisecondsSinceEpoch(ms));
  }

  Future<void> _openDetail(AssignmentItem item) async {
    Haptics.selection();
    if (!item.isSeen) {
      item.isSeen = true;
      RustBridge.invoke('assignments_mark_seen', {'id': item.id}).catchError((_) => null);
    }
    if (!mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => AssignmentDetailScreen(item: item, appState: widget.appState),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;

    final siteMap = <String, String>{};
    for (final item in _items) {
      if (item.siteId.isNotEmpty && !siteMap.containsKey(item.siteId)) {
        siteMap[item.siteId] = item.siteTitle.isNotEmpty ? item.siteTitle : item.siteId;
      }
    }
    final siteEntries = siteMap.entries.toList()..sort((a, b) => a.value.compareTo(b.value));

    final filtered = _items.where((a) {
      if (widget.subjectId == null && _siteFilter != null && _siteFilter!.isNotEmpty) {
        if (a.siteId != _siteFilter) return false;
      }
      if (_statusFilter != 'all' && _statusKey(a) != _statusFilter) return false;
      if (_search.isNotEmpty) {
        final hay = '${a.title} ${a.siteTitle}'.toLowerCase();
        if (!hay.contains(_search)) return false;
      }
      return true;
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: Text(
          widget.subjectName ?? i18n.t('assignments.title'),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: () {
              Haptics.light();
              _load(refresh: true);
            },
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
            child: Column(
              children: [
                TextField(
                  onChanged: (v) => setState(() => _search = v.trim().toLowerCase()),
                  decoration: InputDecoration(
                    hintText: i18n.t('assignments.searchHint'),
                    prefixIcon: const Icon(Icons.search, size: 20),
                    isDense: true,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                  ),
                ),
                const SizedBox(height: 8),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      for (final entry in [
                        ('all', i18n.t('assignments.filterAll')),
                        ('open', i18n.t('assignments.filterOpen')),
                        ('submitted', i18n.t('assignments.filterSubmitted')),
                        ('closed', i18n.t('assignments.filterClosed')),
                      ])
                        Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: ChoiceChip(
                            label: Text(entry.$2),
                            selected: _statusFilter == entry.$1,
                            onSelected: (_) => setState(() => _statusFilter = entry.$1),
                          ),
                        ),
                    ],
                  ),
                ),
                if (widget.subjectId == null && siteEntries.length > 1) ...[
                  const SizedBox(height: 6),
                  DropdownButtonFormField<String>(
                    initialValue: siteMap.containsKey(_siteFilter) ? _siteFilter : '',
                    isExpanded: true,
                    decoration: InputDecoration(
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                    items: [
                      DropdownMenuItem(value: '', child: Text(i18n.t('assignments.allSubjects'))),
                      ...siteEntries.map(
                        (e) => DropdownMenuItem(
                          value: e.key,
                          child: Text(e.value, maxLines: 1, overflow: TextOverflow.ellipsis),
                        ),
                      ),
                    ],
                    onChanged: (v) =>
                        setState(() => _siteFilter = (v == null || v.isEmpty) ? null : v),
                  ),
                ],
              ],
            ),
          ),
          Expanded(
            child: _loading && _items.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : _error != null && _items.isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text(_error!, textAlign: TextAlign.center),
                        ),
                      )
                    : RefreshIndicator(
                        onRefresh: () => _load(refresh: true),
                        child: filtered.isEmpty
                            ? ListView(
                                children: [
                                  const SizedBox(height: 80),
                                  Center(
                                    child: Text(
                                      i18n.t('assignments.empty'),
                                      style: TextStyle(color: cs.onSurfaceVariant),
                                    ),
                                  ),
                                ],
                              )
                            : ListView.separated(
                                itemCount: filtered.length,
                                separatorBuilder: (_, __) => const Divider(height: 1),
                                itemBuilder: (_, idx) {
                                  final item = filtered[idx];
                                  final key = _statusKey(item);
                                  final col = _statusColor(key, cs);
                                  return ListTile(
                                    onTap: () => _openDetail(item),
                                    leading: CircleAvatar(
                                      backgroundColor: col.withValues(alpha: 0.16),
                                      child: Icon(Icons.assignment_outlined, size: 20, color: col),
                                    ),
                                    title: Text(
                                      item.title.isEmpty ? '(Sin título)' : item.title,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontWeight: key == 'open' ? FontWeight.w700 : FontWeight.w500,
                                      ),
                                    ),
                                    subtitle: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        const SizedBox(height: 2),
                                        Text(
                                          item.siteTitle.isNotEmpty ? item.siteTitle : 'GENERAL',
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w600,
                                            color: cs.primary,
                                          ),
                                        ),
                                        Text(
                                          '${i18n.t("assignments.dueLabel")}: ${_formatDate(item.dueTimeMs)}',
                                          style: TextStyle(
                                            fontSize: 11.5,
                                            color: cs.onSurfaceVariant,
                                          ),
                                        ),
                                      ],
                                    ),
                                    trailing: Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                        vertical: 4,
                                      ),
                                      decoration: BoxDecoration(
                                        color: col.withValues(alpha: 0.14),
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                      child: Text(
                                        _statusLabel(key),
                                        style: TextStyle(
                                          fontSize: 11,
                                          fontWeight: FontWeight.w600,
                                          color: col,
                                        ),
                                      ),
                                    ),
                                  );
                                },
                              ),
                      ),
          ),
        ],
      ),
    );
  }
}

bool _isSakaiAttachmentUrl(Uri uri) {
  final host = uri.host.toLowerCase();
  if (!host.contains('miaulario.unavarra.es')) return false;
  final path = uri.path.toLowerCase();
  if (path.startsWith('/access/') || path.contains('/attachment/')) return true;
  final lastSeg = uri.pathSegments.isNotEmpty ? uri.pathSegments.last.toLowerCase() : '';
  final dotIdx = lastSeg.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < lastSeg.length - 1) {
    final ext = lastSeg.substring(dotIdx + 1);
    const fileExts = {
      'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
      'odt', 'ods', 'odp', 'rtf', 'txt', 'csv', 'md',
      'zip', 'rar', '7z', 'tar', 'gz',
      'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp',
      'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov',
      'py', 'java', 'c', 'cpp', 'h', 'rs', 'js', 'ts', 'json', 'xml', 'sql',
    };
    if (fileExts.contains(ext)) return true;
  }
  return false;
}

bool _isUpnaOrSsoHost(Uri uri) {
  final host = uri.host.toLowerCase();
  return host.isEmpty ||
      host.endsWith('unavarra.es') ||
      host.endsWith('rediris.es') ||
      host == 'localhost';
}

Future<void> _attachAndroidFileSelector(WebViewController ctrl) async {
  final platform = ctrl.platform;
  if (platform is AndroidWebViewController) {
    await platform.setAllowFileAccess(true);
    await platform.setAllowContentAccess(true);
    await platform.setOnShowFileSelector((FileSelectorParams params) async {
      try {
        final allowMultiple = params.mode == FileSelectorMode.openMultiple;
        final result = await FilePicker.platform.pickFiles(
          allowMultiple: allowMultiple,
          withData: false,
        );
        if (result == null || result.files.isEmpty) {
          return const <String>[];
        }
        return result.paths
            .whereType<String>()
            .where((p) => p.isNotEmpty)
            .map((p) => Uri.file(p).toString())
            .toList();
      } catch (_) {
        return const <String>[];
      }
    });
  }
}

Future<void> _openSakaiAttachmentInApp(
  BuildContext context, {
  required String url,
  String fallbackName = '',
  String? cookieHeader,
}) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  final displayName = fallbackName.isNotEmpty
      ? fallbackName
      : (Uri.tryParse(url)?.pathSegments.lastOrNull ?? 'adjunto');

  messenger?.hideCurrentSnackBar();
  messenger?.showSnackBar(
    SnackBar(
      content: Text('Descargando $displayName...'),
      duration: const Duration(seconds: 2),
    ),
  );

  try {
    final res = await RustBridge.invoke('download_sakai_attachment', {
      'url': url,
      'file_name': fallbackName,
    }) as Map<String, dynamic>;
    final localPath = (res['local_path'] ?? '') as String;
    if (localPath.isNotEmpty) {
      final openRes = await OpenFilex.open(localPath);
      if (openRes.type == ResultType.done) return;
    }
    throw Exception('No se pudo abrir el archivo');
  } catch (_) {
    if (!context.mounted) return;
    // Fallback: open in an authenticated MiAulario WebView
    var cookie = cookieHeader ?? '';
    if (cookie.isEmpty) {
      try {
        final sess = await RustBridge.invoke('citas_portal_session', {'url': url})
            as Map<String, dynamic>;
        cookie = (sess['cookie'] ?? '') as String;
      } catch (_) {}
    }
    if (!context.mounted) return;
    if (cookie.isNotEmpty) {
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => AssignmentPortalWebViewScreen(
            title: displayName,
            url: url,
            cookieHeader: cookie,
            interceptAttachments: false,
          ),
        ),
      );
    } else {
      final uri = Uri.tryParse(url);
      if (uri != null) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      }
    }
  }
}

class AssignmentDetailScreen extends StatefulWidget {
  final AssignmentItem item;
  final AppState appState;

  const AssignmentDetailScreen({
    super.key,
    required this.item,
    required this.appState,
  });

  @override
  State<AssignmentDetailScreen> createState() => _AssignmentDetailScreenState();
}

class _AssignmentDetailScreenState extends State<AssignmentDetailScreen> {
  static const String _kCleanSakaiAssignmentJs = r'''
(function() {
  if (!location.hostname.includes('miaulario.unavarra.es')) return;

  function isAttachmentOrExternalHref(href) {
    try {
      var u = new URL(href, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      var host = u.hostname.toLowerCase();
      if (!host.endsWith('unavarra.es') && !host.endsWith('rediris.es')) return true;
      var path = u.pathname.toLowerCase();
      if (path.startsWith('/access/') || path.indexOf('/attachment/') !== -1) return true;
      return false;
    } catch (_) {
      return false;
    }
  }

  if (!window.__recursosUpnaLinkFix) {
    window.__recursosUpnaLinkFix = true;
    document.addEventListener('click', function(ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var rawHref = (a.getAttribute('href') || '').trim();
      if (!rawHref || rawHref.startsWith('#') || rawHref.toLowerCase().startsWith('javascript:')) return;
      var target = (a.getAttribute('target') || '').trim().toLowerCase();
      var opensNewWin = Boolean(target && target !== '_self' && target !== '_parent' && target !== '_top');
      if (opensNewWin || a.hasAttribute('download') || isAttachmentOrExternalHref(a.href)) {
        ev.preventDefault();
        ev.stopPropagation();
        try {
          window.top.location.href = a.href;
        } catch (_) {
          location.href = a.href;
        }
      }
    }, true);

    var origOpen = window.open;
    window.open = function(url) {
      if (typeof url === 'string' && url && isAttachmentOrExternalHref(url)) {
        try {
          window.top.location.href = new URL(url, location.href).href;
        } catch (_) {
          location.href = url;
        }
        return null;
      }
      return origOpen ? origOpen.apply(window, arguments) : null;
    };
  }

  if (!location.pathname.includes('/portal/')) return;
  if (!document.getElementById('recursos-upna-clean-sakai')) {
    var st = document.createElement('style');
    st.id = 'recursos-upna-clean-sakai';
    st.textContent = [
      '#mastHead, .Mrphs-topHeader, .Mrphs-mainHeader, .Mrphs-headerLogo,',
      'header.portal-header, .portal-header, #logoWrapper, #topnav_container, .portal-pasystem,',
      'aside#portal-nav-sidebar, #portal-nav-sidebar, .portal-nav-sidebar, .sakai-sitesAndToolsNav,',
      '#siteNavWrapper, .Mrphs-sitesNav, .Mrphs-siteHierarchy, #linkNav,',
      '#toolMenuWrap, #toolMenu, .Mrphs-toolsNav__menuitem, .Mrphs-skipNav, #skipNav,',
      'footer.portal-footer, .portal-footer, .Mrphs-portalFooter, #footer, .Mrphs-footer,',
      'nav.portal-mobilebar, .portal-mobilebar, #portalChat, .Mrphs-portalChat,',
      '#roleSwitch, .Mrphs-roleSwitch, .portal-role-switch,',
      '.Mrphs-toolTitleNav, .Mrphs-toolTitleNav__button_container, .Mrphs-toolTitleNav__link--help, .Mrphs-toolTitleNav__link--directurl {',
      '  display: none !important;',
      '}',
      'html, body {',
      '  overflow: auto !important;',
      '  overflow-x: hidden !important;',
      '  height: auto !important;',
      '  min-height: 100% !important;',
      '}',
      '#pageBody, .portal-container, .Mrphs-portalWrapper {',
      '  display: block !important;',
      '  grid-template-columns: 1fr !important;',
      '  overflow: visible !important;',
      '  margin: 0 !important;',
      '  padding: 0 !important;',
      '  height: auto !important;',
      '  max-height: none !important;',
      '  min-height: 100% !important;',
      '}',
      '.portal-main-container, .Mrphs-pagebody, #content, .Mrphs-container, .Mrphs-pageColumns--single, .Mrphs-mainContent, main {',
      '  overflow: visible !important;',
      '  height: auto !important;',
      '  max-height: none !important;',
      '  margin: 0 !important;',
      '  padding: 6px 10px !important;',
      '  max-width: 100% !important;',
      '  width: 100% !important;',
      '  left: 0 !important;',
      '}',
      '.portletBody { padding: 8px 10px !important; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }
  try {
    var forms = document.querySelectorAll('form[action]');
    for (var i = 0; i < forms.length; i++) {
      var act = forms[i].getAttribute('action') || '';
      if (act.indexOf('sakai.state.reset=') !== -1 || act.indexOf('sakai_action=doView_submission') !== -1) {
        forms[i].setAttribute(
          'action',
          act
            .replace(/([?&])sakai\.state\.reset=[^&]*&?/gi, '$1')
            .replace(/([?&])sakai_action=doView_submission&?/gi, '$1')
            .replace(/[?&]$/, '')
        );
      }
    }
  } catch (_) {}
})();
''';

  WebViewController? _portalCtrl;
  String _cookieHeader = '';
  bool _loadingPortal = false;
  bool _portalPageLoading = false;
  String? _portalError;

  @override
  void initState() {
    super.initState();
    _loadEmbeddedPortal();
  }

  Future<void> _loadEmbeddedPortal() async {
    Haptics.light();
    setState(() {
      _loadingPortal = true;
      _portalPageLoading = true;
      _portalError = null;
    });
    try {
      final res = await RustBridge.invoke('assignment_portal_session', {
        'site_id': widget.item.siteId,
        'assignment_id': widget.item.id,
        'fallback_url': widget.item.webUrl,
      }) as Map<String, dynamic>;
      final url = (res['url'] ?? widget.item.webUrl) as String;
      final cookieHeader = (res['cookie'] ?? '') as String;
      _cookieHeader = cookieHeader;

      final cookieMgr = WebViewCookieManager();
      for (final raw in cookieHeader.split(';')) {
        final idx = raw.indexOf('=');
        if (idx <= 0) continue;
        final name = raw.substring(0, idx).trim();
        final value = raw.substring(idx + 1).trim();
        if (name.isEmpty || value.isEmpty) continue;
        await cookieMgr.setCookie(
          WebViewCookie(
            name: name,
            value: value,
            domain: 'miaulario.unavarra.es',
            path: '/',
          ),
        );
      }

      late final WebViewController ctrl;
      ctrl = WebViewController()
        ..setJavaScriptMode(JavaScriptMode.unrestricted)
        ..setNavigationDelegate(
          NavigationDelegate(
            onNavigationRequest: (NavigationRequest req) {
              final uri = Uri.tryParse(req.url);
              if (uri != null && (uri.scheme == 'http' || uri.scheme == 'https')) {
                if (_isSakaiAttachmentUrl(uri)) {
                  if (mounted) {
                    _openSakaiAttachmentInApp(
                      context,
                      url: req.url,
                      cookieHeader: _cookieHeader,
                    );
                  }
                  return NavigationDecision.prevent;
                }
                if (!_isUpnaOrSsoHost(uri)) {
                  launchUrl(uri, mode: LaunchMode.externalApplication);
                  return NavigationDecision.prevent;
                }
              }
              return NavigationDecision.navigate;
            },
            onPageStarted: (_) {
              if (mounted) setState(() => _portalPageLoading = true);
            },
            onPageFinished: (_) async {
              try {
                await ctrl.runJavaScript(_kCleanSakaiAssignmentJs);
              } catch (_) {}
              await Future<void>.delayed(const Duration(milliseconds: 120));
              if (mounted) setState(() => _portalPageLoading = false);
            },
          ),
        );
      await _attachAndroidFileSelector(ctrl);
      await ctrl.loadRequest(Uri.parse(url));

      if (mounted) {
        setState(() {
          _portalCtrl = ctrl;
          _loadingPortal = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _portalError = e.toString().replaceFirst('Exception: ', '');
          _loadingPortal = false;
          _portalPageLoading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;
    final dueStr = widget.item.dueTimeMs > 0
        ? DateFormat('dd MMM yyyy · HH:mm')
            .format(DateTime.fromMillisecondsSinceEpoch(widget.item.dueTimeMs))
        : '—';

    return Scaffold(
      appBar: AppBar(
        title: Text(
          widget.item.siteTitle.isNotEmpty ? widget.item.siteTitle : i18n.t('assignments.title'),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            decoration: BoxDecoration(
              color: cs.surfaceContainerLow,
              border: Border(bottom: BorderSide(color: cs.outlineVariant)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  widget.item.title.isEmpty ? '(Sin título)' : widget.item.title,
                  style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 6),
                Text(
                  '${i18n.t("assignments.dueLabel")}: $dueStr',
                  style: TextStyle(fontSize: 12.5, color: cs.onSurfaceVariant),
                ),
              ],
            ),
          ),
          Expanded(
            child: _buildEmbeddedPortalPane(i18n),
          ),
        ],
      ),
    );
  }

  Widget _buildEmbeddedPortalPane(dynamic i18n) {
    if (_portalError != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(_portalError!, textAlign: TextAlign.center),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _loadEmbeddedPortal,
                child: Text(i18n.t('assignments.refresh')),
              ),
            ],
          ),
        ),
      );
    }
    if (_portalCtrl == null || _loadingPortal) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const CircularProgressIndicator(),
            const SizedBox(height: 12),
            Text(i18n.t('assignments.loadingSubmit')),
          ],
        ),
      );
    }
    return Stack(
      children: [
        WebViewWidget(controller: _portalCtrl!),
        if (_portalPageLoading)
          Positioned.fill(
            child: ColoredBox(
              color: Theme.of(context).colorScheme.surface,
              child: const Center(child: CircularProgressIndicator()),
            ),
          ),
      ],
    );
  }
}

class AssignmentPortalWebViewScreen extends StatefulWidget {
  final String title;
  final String url;
  final String cookieHeader;
  final bool interceptAttachments;

  const AssignmentPortalWebViewScreen({
    super.key,
    required this.title,
    required this.url,
    required this.cookieHeader,
    this.interceptAttachments = true,
  });

  @override
  State<AssignmentPortalWebViewScreen> createState() => _AssignmentPortalWebViewScreenState();
}

class _AssignmentPortalWebViewScreenState extends State<AssignmentPortalWebViewScreen> {
  static const String _kCleanSakaiAssignmentJs = r'''
(function() {
  if (!location.hostname.includes('miaulario.unavarra.es')) return;
  if (!location.pathname.includes('/portal/')) return;
  if (!document.getElementById('recursos-upna-clean-sakai')) {
    var st = document.createElement('style');
    st.id = 'recursos-upna-clean-sakai';
    st.textContent = [
      '#mastHead, .Mrphs-topHeader, .Mrphs-mainHeader, .Mrphs-headerLogo,',
      'header.portal-header, .portal-header, #logoWrapper, #topnav_container, .portal-pasystem,',
      'aside#portal-nav-sidebar, #portal-nav-sidebar, .portal-nav-sidebar, .sakai-sitesAndToolsNav,',
      '#siteNavWrapper, .Mrphs-sitesNav, .Mrphs-siteHierarchy, #linkNav,',
      '#toolMenuWrap, #toolMenu, .Mrphs-toolsNav__menuitem, .Mrphs-skipNav, #skipNav,',
      'footer.portal-footer, .portal-footer, .Mrphs-portalFooter, #footer, .Mrphs-footer,',
      'nav.portal-mobilebar, .portal-mobilebar, #portalChat, .Mrphs-portalChat,',
      '#roleSwitch, .Mrphs-roleSwitch, .portal-role-switch,',
      '.Mrphs-toolTitleNav, .Mrphs-toolTitleNav__button_container, .Mrphs-toolTitleNav__link--help, .Mrphs-toolTitleNav__link--directurl {',
      '  display: none !important;',
      '}',
      'html, body {',
      '  overflow: auto !important;',
      '  overflow-x: hidden !important;',
      '  height: auto !important;',
      '  min-height: 100% !important;',
      '}',
      '#pageBody, .portal-container, .Mrphs-portalWrapper {',
      '  display: block !important;',
      '  grid-template-columns: 1fr !important;',
      '  overflow: visible !important;',
      '  margin: 0 !important;',
      '  padding: 0 !important;',
      '  height: auto !important;',
      '  max-height: none !important;',
      '  min-height: 100% !important;',
      '}',
      '.portal-main-container, .Mrphs-pagebody, #content, .Mrphs-container, .Mrphs-pageColumns--single, .Mrphs-mainContent, main {',
      '  overflow: visible !important;',
      '  height: auto !important;',
      '  max-height: none !important;',
      '  margin: 0 !important;',
      '  padding: 6px 10px !important;',
      '  max-width: 100% !important;',
      '  width: 100% !important;',
      '  left: 0 !important;',
      '}',
      '.portletBody { padding: 8px 10px !important; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }
  var target = document.getElementById('clonableUpload')
    || document.getElementById('attachmentspanel')
    || document.getElementById('addSubmissionForm');
  if (target && window.scrollY < 40) {
    var panel = target.closest('.highlightPanel') || target;
    setTimeout(function() {
      try { panel.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
    }, 150);
  }
})();
''';

  WebViewController? _ctrl;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _initWebView();
  }

  Future<void> _initWebView() async {
    final cookieMgr = WebViewCookieManager();
    for (final raw in widget.cookieHeader.split(';')) {
      final idx = raw.indexOf('=');
      if (idx <= 0) continue;
      final name = raw.substring(0, idx).trim();
      final value = raw.substring(idx + 1).trim();
      if (name.isEmpty || value.isEmpty) continue;
      await cookieMgr.setCookie(
        WebViewCookie(
          name: name,
          value: value,
          domain: 'miaulario.unavarra.es',
          path: '/',
        ),
      );
    }

    late final WebViewController ctrl;
    ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (NavigationRequest req) {
            final uri = Uri.tryParse(req.url);
            if (uri != null && (uri.scheme == 'http' || uri.scheme == 'https')) {
              if (widget.interceptAttachments && _isSakaiAttachmentUrl(uri)) {
                if (mounted) {
                  _openSakaiAttachmentInApp(
                    context,
                    url: req.url,
                    cookieHeader: widget.cookieHeader,
                  );
                }
                return NavigationDecision.prevent;
              }
              if (!_isUpnaOrSsoHost(uri)) {
                launchUrl(uri, mode: LaunchMode.externalApplication);
                return NavigationDecision.prevent;
              }
            }
            return NavigationDecision.navigate;
          },
          onPageFinished: (_) async {
            try {
              await ctrl.runJavaScript(_kCleanSakaiAssignmentJs);
            } catch (_) {}
            if (mounted) setState(() => _loading = false);
          },
        ),
      );
    await _attachAndroidFileSelector(ctrl);
    await ctrl.loadRequest(Uri.parse(widget.url));

    if (mounted) {
      setState(() => _ctrl = ctrl);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title, maxLines: 1, overflow: TextOverflow.ellipsis),
      ),
      body: Stack(
        children: [
          if (_ctrl != null) WebViewWidget(controller: _ctrl!),
          if (_loading || _ctrl == null) const LinearProgressIndicator(),
        ],
      ),
    );
  }
}
