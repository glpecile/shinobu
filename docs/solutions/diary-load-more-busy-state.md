# Keep the Diary calendar button in sync with pagination

Legend List caches the rendered cells while their item data and `extraData`
stay the same. Fetching an older page changes `isFetchingNextPage` before it
changes the rows. The inline calendar reads this flag through `renderItem`,
so include it in `extraData` to update the mounted button when the request
starts and ends.
