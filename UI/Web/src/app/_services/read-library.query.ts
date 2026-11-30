import {inject, Injectable} from '@angular/core';
import {map} from 'rxjs';
import {SeriesService} from './series.service';
import {Series} from '../_models/series';
import {FilterV2} from '../_models/metadata/v2/filter-v2';
import {FilterStatement} from '../_models/metadata/v2/filter-statement';
import {FilterComparison} from '../_models/metadata/v2/filter-comparison';
import {FilterCombination} from '../_models/metadata/v2/filter-combination';
import {FilterEntityType} from '../_models/metadata/v2/filter-entity-type';
import {SeriesFilterField} from '../_models/metadata/v2/series-filter-field';
import {SeriesSortField} from '../_models/metadata/series-filter';
import {QueryContext} from '../_models/metadata/v2/query-context';

export type ReadFilter = 'all' | 'reading' | 'unread' | 'finished';
export type ReadSort = 'added' | 'title' | 'recent-read';

export interface ReadQuery {
  libraryId?: number;
  filter?: ReadFilter;
  sort?: ReadSort;
  search?: string;
  pageNumber?: number;
  pageSize?: number;
}

/**
 * The few library questions the read. screens ask, written as Kavita filters.
 */
@Injectable({providedIn: 'root'})
export class ReadLibraryQuery {
  private readonly seriesService = inject(SeriesService);

  build(q: ReadQuery): FilterV2<SeriesFilterField, SeriesSortField> {
    const st: FilterStatement<SeriesFilterField>[] = [];
    if (q.libraryId) st.push({field: SeriesFilterField.Libraries, comparison: FilterComparison.Contains, value: String(q.libraryId)});
    switch (q.filter) {
      case 'reading':
        st.push({field: SeriesFilterField.ReadProgress, comparison: FilterComparison.GreaterThan, value: '0'});
        st.push({field: SeriesFilterField.ReadProgress, comparison: FilterComparison.LessThan, value: '100'});
        break;
      case 'unread':
        st.push({field: SeriesFilterField.ReadProgress, comparison: FilterComparison.Equal, value: '0'});
        break;
      case 'finished':
        st.push({field: SeriesFilterField.ReadProgress, comparison: FilterComparison.Equal, value: '100'});
        break;
    }
    if (q.search?.trim()) st.push({field: SeriesFilterField.SeriesName, comparison: FilterComparison.Matches, value: q.search.trim()});
    const sort = q.sort === 'title' ? {sortField: SeriesSortField.SortName, isAscending: true}
      : q.sort === 'recent-read' ? {sortField: SeriesSortField.ReadProgress, isAscending: false}
      : {sortField: SeriesSortField.Created, isAscending: false};
    return {statements: st, combination: FilterCombination.And, sortOptions: sort, entityType: FilterEntityType.Series, limitTo: 0};
  }

  page(q: ReadQuery) {
    return this.seriesService.getAllSeriesV2(q.pageNumber ?? 1, q.pageSize ?? 48, this.build(q), QueryContext.None).pipe(
      map(r => ({items: (r.result || []) as Series[], total: r.pagination?.totalItems ?? (r.result || []).length})),
    );
  }

  count(q: ReadQuery) {
    return this.page({...q, pageNumber: 1, pageSize: 1}).pipe(map(r => r.total));
  }
}
