import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'board_filters.dart';
import 'labels.dart';
import 'workspace_controller.dart';

/// Ricerca + filtri. Su schermi larghi i filtri sono in riga; su quelli
/// stretti stanno in un pannello aperto dal pulsante "Filtri" (come il web).
class FilterBar extends StatefulWidget {
  const FilterBar({super.key, required this.ws, required this.compact});

  final WorkspaceController ws;
  final bool compact;

  @override
  State<FilterBar> createState() => _FilterBarState();
}

class _FilterBarState extends State<FilterBar> {
  late final _search = TextEditingController(text: widget.ws.filters.search);
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  void _applySearch(String value, {bool now = false}) {
    _debounce?.cancel();
    void apply() =>
        widget.ws.setFilters(widget.ws.filters.copyWith(search: value));
    if (now) {
      apply();
    } else {
      _debounce = Timer(const Duration(milliseconds: 400), apply);
    }
  }

  void _openPanel() {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: ListenableBuilder(
            listenable: widget.ws,
            builder: (context, _) => FilterPanel(ws: widget.ws),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final search = TextField(
      key: const Key('board-search'),
      controller: _search,
      decoration: const InputDecoration(
        isDense: true,
        prefixIcon: Icon(Icons.search),
        hintText: 'Descrivi il task che cerchi...',
        border: OutlineInputBorder(),
      ),
      onChanged: _applySearch,
      onSubmitted: (v) => _applySearch(v, now: true),
    );
    final count = widget.ws.filters.activeCount;

    if (widget.compact) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
        child: Row(
          children: [
            Expanded(child: search),
            const SizedBox(width: 8),
            OutlinedButton.icon(
              onPressed: _openPanel,
              icon: const Icon(Icons.filter_list),
              label: Text(count > 0 ? 'Filtri ($count)' : 'Filtri'),
            ),
          ],
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(width: 420, child: search),
          const SizedBox(height: 8),
          FilterPanel(ws: widget.ws),
        ],
      ),
    );
  }
}

/// Chip e menu dei filtri, condivisi tra riga (desktop) e pannello (mobile).
class FilterPanel extends StatelessWidget {
  const FilterPanel({super.key, required this.ws});

  final WorkspaceController ws;

  @override
  Widget build(BuildContext context) {
    final f = ws.filters;
    final tags = ws.availableTags;
    final assignees = ws.availableAssignees;
    void set(BoardFilters next) => ws.setFilters(next);

    return Wrap(
      spacing: 8,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        FilterChip(
          label: const Text('Assegnati a me'),
          selected: f.assignedToMe,
          onSelected: (v) => set(f.copyWith(assignedToMe: v)),
        ),
        for (final p in priorities)
          FilterChip(
            label: Text(priorityLabels[p]!),
            selected: f.priorities.contains(p),
            onSelected: (v) => set(
              f.copyWith(
                priorities: v
                    ? {...f.priorities, p}
                    : ({...f.priorities}..remove(p)),
              ),
            ),
          ),
        FilterChip(
          label: const Text('Solo bloccati'),
          selected: f.blockedOnly,
          onSelected: (v) => set(f.copyWith(blockedOnly: v)),
        ),
        FilterChip(
          label: const Text('Mostra sotto-task'),
          selected: f.showSubtasks,
          onSelected: (v) => set(f.copyWith(showSubtasks: v)),
        ),
        if (tags.isNotEmpty || f.tag != null)
          _sized(
            DropdownButton<String?>(
              isExpanded: true,
              value: f.tag,
              hint: const Text('Tutti i tag'),
              onChanged: (v) => set(f.copyWith(tag: v)),
              items: [
                const DropdownMenuItem(value: null, child: Text('Tutti i tag')),
                for (final t in {...tags, if (f.tag != null) f.tag!})
                  DropdownMenuItem(
                    value: t,
                    child: Text('#$t', overflow: TextOverflow.ellipsis),
                  ),
              ],
            ),
          ),
        _sized(
          DropdownButton<String?>(
            isExpanded: true,
            value: f.assignee,
            hint: const Text('Tutti gli assegnatari'),
            onChanged: (v) => set(f.copyWith(assignee: v)),
            items: [
              const DropdownMenuItem(
                value: null,
                child: Text('Tutti gli assegnatari'),
              ),
              const DropdownMenuItem(
                value: unassignedFilter,
                child: Text('Non assegnato'),
              ),
              for (final a in assignees)
                DropdownMenuItem(
                  value: a.id,
                  child: Text(a.name, overflow: TextOverflow.ellipsis),
                ),
              if (f.assignee != null &&
                  f.assignee != unassignedFilter &&
                  !assignees.any((a) => a.id == f.assignee))
                DropdownMenuItem(
                  value: f.assignee,
                  child: const Text('Assegnatario'),
                ),
            ],
          ),
        ),
        if (ws.isAggregated && ws.projects.isNotEmpty) ...[
          const Text('Progetti inclusi:'),
          for (final p in ws.projects)
            FilterChip(
              label: Text(p.name),
              selected: ws.isProjectIncluded(p.id),
              onSelected: (_) => ws.toggleAggregatedProject(p.id),
            ),
        ],
      ],
    );
  }
}

/// Larghezza fissa per i menu: in un Wrap un menu senza limiti puo' sforare.
Widget _sized(Widget dropdown) => SizedBox(width: 220, child: dropdown);
