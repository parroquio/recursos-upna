import 'dart:async';

import 'package:flutter/material.dart';

import '../models/models.dart';
import '../services/haptics.dart';
import '../services/rust_bridge.dart';
import '../state/app_state.dart';
import 'settings_screen.dart';

enum _ScheduleViewMode { day, week }

class ScheduleScreen extends StatefulWidget {
  final AppState appState;

  const ScheduleScreen({super.key, required this.appState});

  @override
  State<ScheduleScreen> createState() => ScheduleScreenState();
}

class ScheduleScreenState extends State<ScheduleScreen> {
  static const List<Color> _palette = [
    Color(0xFFE32526), // Rojo
    Color(0xFF2563EB), // Azul cobalto
    Color(0xFF10B981), // Esmeralda
    Color(0xFFF59E0B), // Ámbar
    Color(0xFF8B5CF6), // Violeta
    Color(0xFFEC4899), // Rosa fucsia
    Color(0xFF06B6D4), // Cian
    Color(0xFFF97316), // Naranja
    Color(0xFF84CC16), // Lima
    Color(0xFF6366F1), // Índigo
    Color(0xFF14B8A6), // Turquesa
    Color(0xFFEAB308), // Amarillo
    Color(0xFFD946EF), // Magenta
    Color(0xFF0EA5E9), // Azul cielo
  ];

  _ScheduleViewMode _mode = _ScheduleViewMode.day;
  DateTime _selectedDate = _normalizeToWorkday(_stripTime(DateTime.now()));
  List<ScheduleEvent> _events = [];
  List<HiddenScheduleRule> _hiddenRules = [];
  final Set<String> _syncedWeeks = {};
  bool _syncing = false;
  bool _showSyncIndicator = false;
  Timer? _syncIndicatorTimer;
  String? _error;

  @override
  void dispose() {
    _syncIndicatorTimer?.cancel();
    super.dispose();
  }

  static DateTime _stripTime(DateTime d) => DateTime(d.year, d.month, d.day);

  static DateTime _normalizeToWorkday(DateTime d) {
    final clean = _stripTime(d);
    if (clean.weekday == DateTime.saturday) return clean.add(const Duration(days: 2));
    if (clean.weekday == DateTime.sunday) return clean.add(const Duration(days: 1));
    return clean;
  }

  static DateTime _addWorkdays(DateTime d, int delta) {
    var cur = _stripTime(d);
    final step = delta >= 0 ? 1 : -1;
    var remaining = delta.abs();
    while (remaining > 0) {
      cur = cur.add(Duration(days: step));
      if (cur.weekday != DateTime.saturday && cur.weekday != DateTime.sunday) {
        remaining--;
      }
    }
    return cur;
  }

  static String _formatIso(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  static DateTime _mondayOf(DateTime d) =>
      _stripTime(d).subtract(Duration(days: d.weekday - DateTime.monday));

  @override
  void initState() {
    super.initState();
    unawaited(_loadWeekForDate(_selectedDate, forceSync: false));
  }

  Future<void> reloadFromCache() async {
    await _loadWeekForDate(_selectedDate, forceSync: false);
  }

  Future<void> _loadWeekForDate(DateTime date, {required bool forceSync}) async {
    final targetMonday = _mondayOf(date);
    final targetWeek = _formatIso(targetMonday);

    setState(() {
      _selectedDate = _stripTime(date);
      _error = null;
    });

    try {
      final raw = await RustBridge.invoke('get_schedule_week', {'date': targetWeek});
      if (!mounted) return;
      final data = ScheduleWeekData.fromJson(Map<String, dynamic>.from(raw as Map));
      setState(() {
        _events = data.events;
        _hiddenRules = data.hiddenRules;
      });
    } catch (_) {
      // Cache miss or first run
    }

    if (forceSync || !_syncedWeeks.contains(targetWeek)) {
      _syncIndicatorTimer?.cancel();
      if (mounted) {
        setState(() {
          _syncing = true;
          _showSyncIndicator = false;
          _error = null;
        });
      }
      _syncIndicatorTimer = Timer(const Duration(seconds: 2), () {
        if (mounted && _syncing) {
          setState(() => _showSyncIndicator = true);
        }
      });
      try {
        final raw = await RustBridge.invoke('sync_schedule_week', {'date': targetWeek});
        _syncedWeeks.add(targetWeek);
        if (!mounted) return;
        final data = ScheduleWeekData.fromJson(Map<String, dynamic>.from(raw as Map));
        if (_formatIso(_mondayOf(_selectedDate)) == targetWeek) {
          setState(() {
            _events = data.events;
            _hiddenRules = data.hiddenRules;
            _error = null;
          });
        }
      } catch (e) {
        if (!mounted) return;
        setState(() {
          _error = e.toString().replaceFirst('Exception: ', '');
        });
      } finally {
        _syncIndicatorTimer?.cancel();
        if (mounted) {
          setState(() {
            _syncing = false;
            _showSyncIndicator = false;
          });
        }
      }
    }
  }

  String _subjectKey(ScheduleEvent ev) =>
      (ev.codAsignatura.isNotEmpty ? ev.codAsignatura : ev.title).trim().toUpperCase();

  Color _colorForEvent(ScheduleEvent ev) {
    final key = _subjectKey(ev);
    final keys = <String>{};
    for (final s in widget.appState.allSubjects) {
      final k = (s.code.isNotEmpty ? s.code : s.name).trim().toUpperCase();
      if (k.isNotEmpty) keys.add(k);
    }
    for (final e in _events) {
      if (!e.isHoliday) {
        final k = _subjectKey(e);
        if (k.isNotEmpty) keys.add(k);
      }
    }
    if (key.isNotEmpty) keys.add(key);
    final sorted = keys.toList()..sort();
    final idx = sorted.indexOf(key);
    return _palette[(idx >= 0 ? idx : 0) % _palette.length];
  }

  List<ScheduleEvent> get _visibleEvents => _events.where((ev) {
        if (ev.isHoliday) return true;
        return !_hiddenRules.any((r) => r.matches(ev));
      }).toList();

  String _dayFullName(int dow) {
    final i18n = widget.appState.i18n;
    const keys = [
      'schedule.dayMon',
      'schedule.dayTue',
      'schedule.dayWed',
      'schedule.dayThu',
      'schedule.dayFri',
      'schedule.daySat',
      'schedule.daySun',
    ];
    return i18n.t(keys[(dow - 1).clamp(0, 6)]);
  }

  String _dayShortName(int dow) {
    final i18n = widget.appState.i18n;
    const keys = [
      'schedule.dayShortMon',
      'schedule.dayShortTue',
      'schedule.dayShortWed',
      'schedule.dayShortThu',
      'schedule.dayShortFri',
      'schedule.dayShortSat',
      'schedule.dayShortSun',
    ];
    return i18n.t(keys[(dow - 1).clamp(0, 6)]);
  }

  static const Map<String, List<String>> _monthsShort = {
    'es': ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
    'eu': ['urt', 'ots', 'mar', 'api', 'mai', 'eka', 'uzt', 'abu', 'ira', 'urr', 'aza', 'abe'],
    'en': ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  };

  static const Map<String, List<String>> _monthsLong = {
    'es': [
      'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
      'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
    ],
    'eu': [
      'Urtarrila', 'Otsaila', 'Martxoa', 'Apirila', 'Maiatza', 'Ekaina',
      'Uztaila', 'Abuztua', 'Iraila', 'Urria', 'Azaroa', 'Abendua',
    ],
    'en': [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ],
  };

  String _monthShort(int month) {
    final lang = widget.appState.i18n.lang;
    final list = _monthsShort[lang] ?? _monthsShort['es']!;
    return list[(month - 1).clamp(0, 11)];
  }

  String _monthLong(int month) {
    final lang = widget.appState.i18n.lang;
    final list = _monthsLong[lang] ?? _monthsLong['es']!;
    return list[(month - 1).clamp(0, 11)];
  }

  String _formatHumanDate(String iso) {
    final dt = DateTime.tryParse(iso);
    if (dt == null) return iso;
    return '${dt.day} ${_monthShort(dt.month)} ${dt.year}';
  }

  void _navigateStep(int delta) {
    Haptics.selection();
    final next = _mode == _ScheduleViewMode.day
        ? _addWorkdays(_selectedDate, delta)
        : _selectedDate.add(Duration(days: delta * 7));
    final curWeek = _formatIso(_mondayOf(_selectedDate));
    final nextWeek = _formatIso(_mondayOf(next));
    if (curWeek == nextWeek) {
      setState(() => _selectedDate = _stripTime(next));
    } else {
      unawaited(_loadWeekForDate(next, forceSync: false));
    }
  }

  void _goToday() {
    Haptics.selection();
    final today = _normalizeToWorkday(DateTime.now());
    final curWeek = _formatIso(_mondayOf(_selectedDate));
    final todayWeek = _formatIso(_mondayOf(today));
    if (curWeek == todayWeek) {
      setState(() => _selectedDate = today);
    } else {
      unawaited(_loadWeekForDate(today, forceSync: false));
    }
  }

  Future<void> _showHideSheet(ScheduleEvent ev) async {
    Haptics.light();
    final i18n = widget.appState.i18n;
    final dayLower = _dayFullName(ev.dayOfWeek).toLowerCase();
    final dateHuman = _formatHumanDate(ev.date);

    final choice = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                i18n.t('schedule.hideModalTitle'),
                style: Theme.of(ctx).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: Theme.of(ctx).colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      ev.title,
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                    ),
                    if (ev.aula.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        ev.aula,
                        style: TextStyle(
                          fontSize: 13,
                          color: Theme.of(ctx).colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                    const SizedBox(height: 4),
                    Text(
                      '${_dayFullName(ev.dayOfWeek)} · ${ev.startTime} – ${ev.endTime}',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: Theme.of(ctx).colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              Text(
                i18n.t('schedule.hideQuestion'),
                style: TextStyle(color: Theme.of(ctx).colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: 10),
              OutlinedButton(
                onPressed: () => Navigator.of(ctx).pop('single'),
                child: Text(
                  i18n.t('schedule.hideOnlyThisDay', {'date': dateHuman}),
                  textAlign: TextAlign.center,
                ),
              ),
              const SizedBox(height: 8),
              FilledButton(
                onPressed: () => Navigator.of(ctx).pop('recurring'),
                child: Text(
                  i18n.t('schedule.hideAllRecurring', {
                    'title': ev.title,
                    'day': dayLower,
                    'start': ev.startTime,
                    'end': ev.endTime,
                  }),
                  textAlign: TextAlign.center,
                ),
              ),
              const SizedBox(height: 4),
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: Text(i18n.t('common.cancel')),
              ),
            ],
          ),
        ),
      ),
    );

    if (choice == null || !mounted) return;
    try {
      final raw = await RustBridge.invoke('hide_schedule_class', {
        'rule_type': choice,
        'event_key': ev.eventKey,
        'cod_asignatura': ev.codAsignatura,
        'title': ev.title,
        'day_of_week': ev.dayOfWeek,
        'start_time': ev.startTime,
        'end_time': ev.endTime,
        'date': ev.date,
        'aula': ev.aula,
      });
      if (!mounted) return;
      final rules = (raw as List)
          .map((e) => HiddenScheduleRule.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      setState(() => _hiddenRules = rules);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(i18n.t('schedule.hiddenToast'))),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
      );
    }
  }

  Future<void> _showHiddenRulesSheet() async {
    Haptics.light();
    final i18n = widget.appState.i18n;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.65),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    i18n.t('schedule.hiddenModalTitle'),
                    style: Theme.of(ctx).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 12),
                  if (_hiddenRules.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 24),
                      child: Text(
                        i18n.t('schedule.hiddenEmpty'),
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Theme.of(ctx).colorScheme.onSurfaceVariant),
                      ),
                    )
                  else
                    Flexible(
                      child: ListView.separated(
                        shrinkWrap: true,
                        itemCount: _hiddenRules.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 8),
                        itemBuilder: (_, idx) {
                          final r = _hiddenRules[idx];
                          final meta = r.ruleType == 'recurring'
                              ? i18n.t('schedule.ruleRecurring', {
                                  'day': _dayFullName(r.dayOfWeek).toLowerCase(),
                                  'start': r.startTime,
                                  'end': r.endTime,
                                })
                              : i18n.t('schedule.ruleSingle', {
                                  'date': _formatHumanDate(r.date),
                                  'start': r.startTime,
                                  'end': r.endTime,
                                });
                          return Container(
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                            decoration: BoxDecoration(
                              color: Theme.of(ctx).colorScheme.surfaceContainerHighest.withValues(alpha: 0.45),
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        r.title,
                                        style: const TextStyle(fontWeight: FontWeight.w700),
                                      ),
                                      const SizedBox(height: 2),
                                      Text(
                                        r.aula.isNotEmpty ? '$meta · ${r.aula}' : meta,
                                        style: TextStyle(
                                          fontSize: 12,
                                          color: Theme.of(ctx).colorScheme.onSurfaceVariant,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                TextButton(
                                  onPressed: () async {
                                    Haptics.light();
                                    try {
                                      final raw = await RustBridge.invoke(
                                        'unhide_schedule_rule',
                                        {'id': r.id},
                                      );
                                      final updated = (raw as List)
                                          .map((e) => HiddenScheduleRule.fromJson(
                                              Map<String, dynamic>.from(e as Map)))
                                          .toList();
                                      if (mounted) {
                                        setState(() => _hiddenRules = updated);
                                      }
                                      setModalState(() {});
                                    } catch (_) {}
                                  },
                                  child: Text(i18n.t('schedule.restore')),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _showMonthPickerSheet() async {
    Haptics.light();
    final i18n = widget.appState.i18n;
    var displayMonth = DateTime(_selectedDate.year, _selectedDate.month, 1);
    final todayIso = _formatIso(_stripTime(DateTime.now()));
    final selectedIso = _formatIso(_selectedDate);
    final selectedWeekStart = _formatIso(_mondayOf(_selectedDate));
    final isWeekMode = _mode == _ScheduleViewMode.week;

    final picked = await showModalBottomSheet<DateTime>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) {
          final cs = Theme.of(ctx).colorScheme;
          final capitalizedTitle = '${_monthLong(displayMonth.month)} ${displayMonth.year}';

          final firstDow = displayMonth.weekday; // 1=Mon..7=Sun
          final gridStart = displayMonth.subtract(Duration(days: firstDow - 1));

          return SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      IconButton(
                        icon: const Icon(Icons.chevron_left),
                        onPressed: () {
                          Haptics.selection();
                          setSheetState(() {
                            displayMonth = DateTime(displayMonth.year, displayMonth.month - 1, 1);
                          });
                        },
                      ),
                      Text(
                        capitalizedTitle,
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                      ),
                      IconButton(
                        icon: const Icon(Icons.chevron_right),
                        onPressed: () {
                          Haptics.selection();
                          setSheetState(() {
                            displayMonth = DateTime(displayMonth.year, displayMonth.month + 1, 1);
                          });
                        },
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Row(
                    children: List.generate(7, (i) {
                      return Expanded(
                        child: Center(
                          child: Text(
                            _dayShortName(i + 1).substring(0, 2),
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                              color: cs.onSurfaceVariant,
                            ),
                          ),
                        ),
                      );
                    }),
                  ),
                  const SizedBox(height: 6),
                  ...List.generate(6, (w) {
                    final rowStart = gridStart.add(Duration(days: w * 7));
                    final rowWeekIso = _formatIso(rowStart);
                    final isSelectedWeek = isWeekMode && rowWeekIso == selectedWeekStart;

                    return Container(
                      margin: const EdgeInsets.symmetric(vertical: 2),
                      decoration: BoxDecoration(
                        color: isSelectedWeek ? cs.primaryContainer.withValues(alpha: 0.7) : null,
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Row(
                        children: List.generate(7, (d) {
                          final cell = rowStart.add(Duration(days: d));
                          final cellIso = _formatIso(cell);
                          final isOutside = cell.month != displayMonth.month;
                          final isWeekend = d >= 5;
                          final isToday = cellIso == todayIso;
                          final isSelectedDay = !isWeekMode && cellIso == selectedIso;

                          return Expanded(
                            child: InkWell(
                              borderRadius: BorderRadius.circular(8),
                              onTap: () {
                                Haptics.selection();
                                Navigator.of(ctx).pop(cell);
                              },
                              child: Container(
                                height: 38,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: isSelectedDay ? cs.primary : null,
                                  borderRadius: BorderRadius.circular(8),
                                  border: isToday && !isSelectedDay
                                      ? Border.all(color: cs.primary, width: 1.5)
                                      : null,
                                ),
                                child: Text(
                                  '${cell.day}',
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    fontWeight: (isToday || isSelectedDay)
                                        ? FontWeight.w700
                                        : FontWeight.w500,
                                    color: isSelectedDay
                                        ? cs.onPrimary
                                        : (isToday
                                            ? cs.primary
                                            : (isOutside || isWeekend
                                                ? cs.onSurfaceVariant.withValues(alpha: 0.45)
                                                : cs.onSurface)),
                                  ),
                                ),
                              ),
                            ),
                          );
                        }),
                      ),
                    );
                  }),
                  const SizedBox(height: 8),
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      onPressed: () {
                        Haptics.selection();
                        Navigator.of(ctx).pop(_normalizeToWorkday(DateTime.now()));
                      },
                      child: Text(i18n.t('schedule.today')),
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );

    if (picked == null || !mounted) return;
    final target = isWeekMode ? _mondayOf(picked) : _normalizeToWorkday(picked);
    final curWeek = _formatIso(_mondayOf(_selectedDate));
    final targetWeek = _formatIso(_mondayOf(target));
    if (curWeek == targetWeek) {
      setState(() => _selectedDate = _stripTime(target));
    } else {
      unawaited(_loadWeekForDate(target, forceSync: false));
    }
  }

  String _headerRangeLabel() {
    if (_mode == _ScheduleViewMode.day) {
      return '${_dayShortName(_selectedDate.weekday)}, ${_selectedDate.day} ${_monthShort(_selectedDate.month)}';
    }
    final mon = _mondayOf(_selectedDate);
    final fri = mon.add(const Duration(days: 4));
    final p1 = '${mon.day} ${_monthShort(mon.month)}';
    final p2 = '${fri.day} ${_monthShort(fri.month)}';
    return '$p1 – $p2';
  }

  @override
  Widget build(BuildContext context) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;
    final visible = _visibleEvents;

    return Scaffold(
      appBar: AppBar(
        title: Text(i18n.t('nav.schedule')),
        actions: [
          if (_hiddenRules.isNotEmpty)
            IconButton(
              tooltip: i18n.t('schedule.hiddenModalTitle'),
              onPressed: _showHiddenRulesSheet,
              icon: Badge(
                label: Text('${_hiddenRules.length}'),
                child: const Icon(Icons.visibility_off_outlined),
              ),
            ),
          IconButton(
            tooltip: i18n.t('schedule.refresh'),
            onPressed: _syncing ? null : () => _loadWeekForDate(_selectedDate, forceSync: true),
            icon: _showSyncIndicator
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.refresh),
          ),
          IconButton(
            tooltip: i18n.t('nav.settings'),
            onPressed: () {
              Haptics.light();
              Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => SettingsScreen(appState: widget.appState)),
              );
            },
            icon: const Icon(Icons.settings_outlined),
          ),
        ],
      ),
      body: Column(
        children: [
          // Top controls: row 1 = Prev / Today / Next + calendar dropdown; row 2 = Day/Week toggle
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
            child: Column(
              children: [
                Row(
                  children: [
                    IconButton(
                      icon: const Icon(Icons.chevron_left),
                      visualDensity: VisualDensity.compact,
                      onPressed: () => _navigateStep(-1),
                    ),
                    TextButton(
                      onPressed: _goToday,
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 8),
                      ),
                      child: Text(i18n.t('schedule.today')),
                    ),
                    IconButton(
                      icon: const Icon(Icons.chevron_right),
                      visualDensity: VisualDensity.compact,
                      onPressed: () => _navigateStep(1),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Align(
                        alignment: Alignment.centerRight,
                        child: InkWell(
                          borderRadius: BorderRadius.circular(8),
                          onTap: _showMonthPickerSheet,
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(Icons.calendar_month_outlined, size: 16),
                                const SizedBox(width: 6),
                                Flexible(
                                  child: Text(
                                    _headerRangeLabel(),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                                  ),
                                ),
                                const SizedBox(width: 2),
                                const Icon(Icons.arrow_drop_down, size: 20),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Center(
                  child: SegmentedButton<_ScheduleViewMode>(
                    showSelectedIcon: false,
                    style: const ButtonStyle(
                      visualDensity: VisualDensity.compact,
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    segments: [
                      ButtonSegment(
                        value: _ScheduleViewMode.day,
                        label: Text(i18n.t('schedule.modeDay'), style: const TextStyle(fontSize: 12.5)),
                      ),
                      ButtonSegment(
                        value: _ScheduleViewMode.week,
                        label: Text(i18n.t('schedule.modeWeek'), style: const TextStyle(fontSize: 12.5)),
                      ),
                    ],
                    selected: {_mode},
                    onSelectionChanged: (sel) {
                      Haptics.selection();
                      setState(() => _mode = sel.first);
                    },
                  ),
                ),
              ],
            ),
          ),

          if (_showSyncIndicator) const LinearProgressIndicator(minHeight: 2),

          if (_error != null)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              color: cs.errorContainer,
              child: Text(
                _error!,
                style: TextStyle(color: cs.onErrorContainer, fontSize: 12.5),
              ),
            ),

          Expanded(
            child: RefreshIndicator(
              onRefresh: () => _loadWeekForDate(_selectedDate, forceSync: true),
              child: _mode == _ScheduleViewMode.day
                  ? _buildDayView(visible)
                  : _buildWeekView(visible),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDayView(List<ScheduleEvent> visible) {
    final i18n = widget.appState.i18n;
    final cs = Theme.of(context).colorScheme;
    final mon = _mondayOf(_selectedDate);
    final hasSat = visible.any((e) => !e.isHoliday && e.dayOfWeek == 6);
    final numDays = hasSat ? 6 : 5;
    final selectedIso = _formatIso(_selectedDate);
    final todayIso = _formatIso(_stripTime(DateTime.now()));

    final dayClasses = visible
        .where((e) => !e.isHoliday && e.date == selectedIso)
        .toList()
      ..sort((a, b) => a.startMinutes.compareTo(b.startMinutes));
    final isHoliday = visible.any((e) => e.isHoliday && e.date == selectedIso);

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 24),
      children: [
        // Mon..Fri day selector pills
        Row(
          children: List.generate(numDays, (i) {
            final d = mon.add(Duration(days: i));
            final iso = _formatIso(d);
            final selected = iso == selectedIso;
            final isToday = iso == todayIso;
            return Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 3),
                child: InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () {
                    Haptics.selection();
                    setState(() => _selectedDate = d);
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    decoration: BoxDecoration(
                      color: selected
                          ? cs.primaryContainer
                          : cs.surfaceContainerHighest.withValues(alpha: 0.45),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: selected
                            ? cs.primary
                            : (isToday ? cs.primary.withValues(alpha: 0.45) : Colors.transparent),
                        width: 1.4,
                      ),
                    ),
                    child: Column(
                      children: [
                        Text(
                          _dayShortName(i + 1),
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                            color: selected ? cs.primary : cs.onSurfaceVariant,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '${d.day}',
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w700,
                            color: selected ? cs.onPrimaryContainer : cs.onSurface,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            );
          }),
        ),
        const SizedBox(height: 14),
        if (isHoliday)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 40),
            child: Center(
              child: Text(
                i18n.t('schedule.holiday'),
                style: TextStyle(color: cs.onSurfaceVariant, fontSize: 15),
              ),
            ),
          )
        else if (dayClasses.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 48),
            child: Center(
              child: Text(
                i18n.t('schedule.emptyDay'),
                style: TextStyle(color: cs.onSurfaceVariant, fontSize: 15),
              ),
            ),
          )
        else
          ...dayClasses.map((ev) {
            final accent = _colorForEvent(ev);
            return Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Material(
                color: cs.surfaceContainerLow,
                borderRadius: BorderRadius.circular(12),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  onTap: () => _showHideSheet(ev),
                  child: Container(
                    decoration: BoxDecoration(
                      border: Border(left: BorderSide(color: accent, width: 4)),
                    ),
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
                    child: Row(
                      children: [
                        SizedBox(
                          width: 58,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                ev.startTime,
                                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                              ),
                              Text(
                                ev.endTime,
                                style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant),
                              ),
                            ],
                          ),
                        ),
                        Container(
                          width: 1,
                          height: 36,
                          margin: const EdgeInsets.only(right: 12),
                          color: cs.outlineVariant,
                        ),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                ev.title,
                                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                              ),
                              if (ev.aula.isNotEmpty) ...[
                                const SizedBox(height: 3),
                                Text(
                                  ev.aula,
                                  style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            );
          }),
      ],
    );
  }

  Widget _buildWeekView(List<ScheduleEvent> visible) {
    final cs = Theme.of(context).colorScheme;
    final mon = _mondayOf(_selectedDate);
    final hasSat = visible.any((e) => !e.isHoliday && e.dayOfWeek == 6);
    final numDays = hasSat ? 6 : 5;
    final todayIso = _formatIso(_stripTime(DateTime.now()));

    const startHour = 8;
    const endHour = 21;
    const hourHeight = 54.0;
    const totalHeight = (endHour - startHour) * hourHeight;
    const timeColWidth = 44.0;

    return LayoutBuilder(
      builder: (context, constraints) {
        final dayColWidth =
            ((constraints.maxWidth - timeColWidth - 8) / numDays).clamp(96.0, 220.0);
        final gridWidth = timeColWidth + dayColWidth * numDays;

        return SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SizedBox(
              width: gridWidth,
              child: Column(
                children: [
                  // Sticky-style day header row
                  Container(
                    decoration: BoxDecoration(
                      color: cs.surfaceContainerLow,
                      border: Border(
                        top: BorderSide(color: cs.outlineVariant),
                        bottom: BorderSide(color: cs.outlineVariant),
                      ),
                    ),
                    child: Row(
                      children: [
                        const SizedBox(width: timeColWidth),
                        ...List.generate(numDays, (i) {
                          final d = mon.add(Duration(days: i));
                          final iso = _formatIso(d);
                          final isToday = iso == todayIso;
                          final isHoliday = visible.any((e) => e.isHoliday && e.date == iso);
                          return Container(
                            width: dayColWidth,
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            decoration: BoxDecoration(
                              color: isToday
                                  ? cs.primary.withValues(alpha: 0.10)
                                  : (isHoliday ? cs.error.withValues(alpha: 0.08) : null),
                              border: Border(left: BorderSide(color: cs.outlineVariant)),
                            ),
                            child: Column(
                              children: [
                                Text(
                                  _dayShortName(i + 1),
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w700,
                                    color: isToday ? cs.primary : cs.onSurfaceVariant,
                                  ),
                                ),
                                Text(
                                  '${d.day}',
                                  style: TextStyle(
                                    fontSize: 14,
                                    fontWeight: FontWeight.w700,
                                    color: isToday ? cs.primary : cs.onSurface,
                                  ),
                                ),
                              ],
                            ),
                          );
                        }),
                      ],
                    ),
                  ),

                  // Time grid body
                  SizedBox(
                    height: totalHeight,
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        // Hour labels
                        SizedBox(
                          width: timeColWidth,
                          child: Column(
                            children: List.generate(endHour - startHour, (idx) {
                              final h = startHour + idx;
                              return Container(
                                height: hourHeight,
                                alignment: Alignment.topRight,
                                padding: const EdgeInsets.only(right: 6, top: 2),
                                decoration: BoxDecoration(
                                  border: Border(bottom: BorderSide(color: cs.outlineVariant.withValues(alpha: 0.5))),
                                ),
                                child: Text(
                                  '${h.toString().padLeft(2, '0')}:00',
                                  style: TextStyle(fontSize: 10, color: cs.onSurfaceVariant),
                                ),
                              );
                            }),
                          ),
                        ),

                        // Day columns
                        ...List.generate(numDays, (i) {
                          final d = mon.add(Duration(days: i));
                          final iso = _formatIso(d);
                          final dayClasses = visible
                              .where((e) => !e.isHoliday && e.date == iso)
                              .toList();
                          final laidOut = _layoutOverlapping(dayClasses);

                          return Container(
                            width: dayColWidth,
                            height: totalHeight,
                            decoration: BoxDecoration(
                              border: Border(left: BorderSide(color: cs.outlineVariant)),
                            ),
                            child: Stack(
                              children: [
                                // Hour lines
                                Column(
                                  children: List.generate(endHour - startHour, (_) {
                                    return Container(
                                      height: hourHeight,
                                      decoration: BoxDecoration(
                                        border: Border(
                                          bottom: BorderSide(
                                            color: cs.outlineVariant.withValues(alpha: 0.45),
                                          ),
                                        ),
                                      ),
                                    );
                                  }),
                                ),
                                // Event blocks (ONLY title + aula)
                                ...laidOut.map((item) {
                                  final ev = item.event;
                                  final sMin = ev.startMinutes.clamp(startHour * 60, endHour * 60);
                                  final eMin = ev.endMinutes
                                      .clamp(sMin + 30, endHour * 60);
                                  final top = ((sMin - startHour * 60) / 60.0) * hourHeight + 1.5;
                                  final height =
                                      (((eMin - sMin) / 60.0) * hourHeight - 3.0).clamp(24.0, totalHeight);
                                  final w = dayColWidth / item.totalCols;
                                  final left = item.col * w;
                                  final accent = _colorForEvent(ev);

                                  return Positioned(
                                    top: top,
                                    left: left + 2,
                                    width: (w - 4).clamp(20.0, dayColWidth),
                                    height: height,
                                    child: Material(
                                      color: accent.withValues(alpha: 0.16),
                                      borderRadius: BorderRadius.circular(6),
                                      clipBehavior: Clip.antiAlias,
                                      child: InkWell(
                                        onTap: () => _showHideSheet(ev),
                                        child: Container(
                                          decoration: BoxDecoration(
                                            border: Border(left: BorderSide(color: accent, width: 3)),
                                          ),
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 5,
                                            vertical: 4,
                                          ),
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                ev.title,
                                                maxLines: height > 60 ? 3 : 2,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  fontSize: 11,
                                                  fontWeight: FontWeight.w700,
                                                  height: 1.15,
                                                  color: cs.onSurface,
                                                ),
                                              ),
                                              if (ev.aula.isNotEmpty && height >= 42) ...[
                                                const SizedBox(height: 2),
                                                Text(
                                                  ev.aula,
                                                  maxLines: 1,
                                                  overflow: TextOverflow.ellipsis,
                                                  style: TextStyle(
                                                    fontSize: 10,
                                                    color: cs.onSurfaceVariant,
                                                  ),
                                                ),
                                              ],
                                            ],
                                          ),
                                        ),
                                      ),
                                    ),
                                  );
                                }),
                              ],
                            ),
                          );
                        }),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  List<_LaidOutEvent> _layoutOverlapping(List<ScheduleEvent> events) {
    final sorted = [...events]..sort((a, b) {
        final cmp = a.startMinutes.compareTo(b.startMinutes);
        return cmp != 0 ? cmp : b.endMinutes.compareTo(a.endMinutes);
      });

    final result = <_LaidOutEvent>[];
    final cluster = <ScheduleEvent>[];
    var clusterEnd = -1;

    void flush() {
      if (cluster.isEmpty) return;
      final colEnds = <int>[];
      final assigned = <int>[];
      for (final ev in cluster) {
        var placed = -1;
        for (var c = 0; c < colEnds.length; c++) {
          if (colEnds[c] <= ev.startMinutes) {
            placed = c;
            colEnds[c] = ev.endMinutes;
            break;
          }
        }
        if (placed == -1) {
          placed = colEnds.length;
          colEnds.add(ev.endMinutes);
        }
        assigned.add(placed);
      }
      final totalCols = colEnds.isEmpty ? 1 : colEnds.length;
      for (var i = 0; i < cluster.length; i++) {
        result.add(_LaidOutEvent(cluster[i], assigned[i], totalCols));
      }
      cluster.clear();
      clusterEnd = -1;
    }

    for (final ev in sorted) {
      if (cluster.isNotEmpty && ev.startMinutes >= clusterEnd) {
        flush();
      }
      cluster.add(ev);
      if (ev.endMinutes > clusterEnd) clusterEnd = ev.endMinutes;
    }
    flush();
    return result;
  }
}

class _LaidOutEvent {
  final ScheduleEvent event;
  final int col;
  final int totalCols;
  _LaidOutEvent(this.event, this.col, this.totalCols);
}
