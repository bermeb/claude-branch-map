export const LoadingSpinner = () => (
  <div className="flex items-center justify-center h-screen">
    <div className="animate-spin rounded-full h-16 w-16 border-t-2 border-b-2 border-[#B3532F]"></div>
  </div>
);

export const ErrorState = ({ message, onRetry }: { message?: string | null; onRetry?: () => void }) => (
  <div className="flex flex-col items-center justify-center h-screen gap-3 px-6 text-center text-gray-600">
    <div className="font-medium">No chat found.</div>
    <div className="text-sm">
      Open a chat on claude.ai. If it is already open, reload the page and try again here.
    </div>
    {message && <div className="text-xs text-gray-400 break-all">Details: {message}</div>}
    {onRetry && (
      <button onClick={onRetry} className="px-3 py-1.5 text-sm text-white bg-blue-600 rounded hover:bg-blue-700">
        Try again
      </button>
    )}
  </div>
);
