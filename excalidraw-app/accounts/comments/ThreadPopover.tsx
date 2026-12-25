import { checkIcon, CloseIcon } from "@excalidraw/excalidraw/components/icons";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";

import { isIdentifyingOff } from "../firebaseAccounts";
import { formatTime } from "../items";
import { ErrorText, getActionErrorMessage, Modal, useAction } from "../ui";

import { COMMENT_MAX_LENGTH } from "./commentStore";

import type { Comment } from "../types";
import type { Thread } from "./threads";
import type { Comments } from "./useComments";

const getErrorMessage = (error: any) =>
  isIdentifyingOff(error)
    ? "Commenting without an account isn't turned on for this site yet. Sign in to comment, or ask whoever sent you the link."
    : error?.code === "permission-denied"
    ? "You can't comment on this drawing anymore."
    : getActionErrorMessage(error);

/** Where a comment is typed. What's in it stays until it's saved. */
const CommentForm = ({
  label,
  submitLabel,
  text,
  onTextChange,
  onSubmit,
  onCancel,
}: {
  label: string;
  submitLabel: string;
  text: string;
  onTextChange: (text: string) => void;
  onSubmit: (text: string) => Promise<unknown>;
  onCancel?: () => void;
}) => {
  const { isBusy, error, run } = useAction();
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // not while the browser still scrolls to where it was
    ref.current?.focus({ preventScroll: true });
  }, []);

  const submit = () => {
    if (text.trim()) {
      run(() => onSubmit(text.trim()), getErrorMessage);
    }
  };

  return (
    <form
      className="comment-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={ref}
        aria-label={label}
        placeholder={label}
        rows={Math.min(6, Math.max(2, text.split("\n").length))}
        maxLength={COMMENT_MAX_LENGTH}
        value={text}
        disabled={isBusy}
        onChange={(event) => onTextChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <ErrorText>{error}</ErrorText>
      <div className="comment-form__buttons">
        {text.length > COMMENT_MAX_LENGTH - 200 && (
          <span>
            {text.length} / {COMMENT_MAX_LENGTH}
          </span>
        )}
        {onCancel && (
          <button type="button" className="accounts-button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="accounts-button accounts-button--primary"
          disabled={isBusy || !text.trim()}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
};

const CommentItem = ({
  comment,
  thread,
  comments,
  ownerId,
  canModerate,
}: {
  comment: Comment;
  thread: Thread;
  comments: Comments;
  ownerId: string | null;
  canModerate: boolean;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const [isRemovingAll, setIsRemovingAll] = useState(false);
  const { isBusy, error, run } = useAction();
  const isOwn = comment.authorId === comments.authorId;

  if (!comment.text) {
    return (
      <li className="comment comment--deleted">
        <p>Comment deleted</p>
      </li>
    );
  }
  if (draft !== null) {
    return (
      <li className="comment">
        <CommentForm
          label="Change your comment"
          submitLabel="Save"
          text={draft}
          onTextChange={setDraft}
          onSubmit={async (text) => {
            await comments.edit(comment.id, text);
            setDraft(null);
          }}
          onCancel={() => setDraft(null)}
        />
      </li>
    );
  }
  return (
    <li className="comment">
      <div className="comment__header">
        <strong>{comment.authorName}</strong>
        {comment.authorId === ownerId && (
          <span className="comment__owner">Owner</span>
        )}
        <time dateTime={new Date(comment.createdAt).toISOString()}>
          {formatTime(comment.createdAt)}
          {comment.editedAt && " (edited)"}
        </time>
      </div>
      <p>{comment.text}</p>
      {(isOwn || canModerate) && (
        <div className="comment__actions">
          {isOwn && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setDraft(comment.text)}
            >
              Edit
            </button>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() =>
              run(() => comments.remove(thread, comment.id), getErrorMessage)
            }
          >
            Delete
          </button>
          {!isOwn && (
            <button type="button" onClick={() => setIsRemovingAll(true)}>
              Delete all by {comment.authorName}
            </button>
          )}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {isRemovingAll && (
        <Modal
          title={`Delete all comments by ${comment.authorName}?`}
          confirmLabel="Delete all"
          isDanger
          onConfirm={() => comments.removeAllBy(comment.authorId)}
          onClose={() => setIsRemovingAll(false)}
        >
          <p>
            All they wrote in this drawing is deleted for good. They can still
            comment as long as the link lets them.
          </p>
        </Modal>
      )}
    </li>
  );
};

/**
 * A thread, or where a new one is started (`thread` is `null` then). `text` is
 * kept outside, as whoever is typing may look around first.
 */
export const ThreadPopover = ({
  thread,
  comments,
  ownerId,
  canModerate,
  text,
  onTextChange,
  onAdd,
  onClose,
  style,
}: {
  thread: Thread | null;
  comments: Comments;
  ownerId: string | null;
  /** can delete what others wrote */
  canModerate: boolean;
  text: string;
  onTextChange: (text: string) => void;
  onAdd: (text: string) => Promise<unknown>;
  onClose: () => void;
  style: React.CSSProperties;
}) => {
  const { isBusy, error, run } = useAction();
  const listRef = useRef<HTMLUListElement>(null);
  const count = thread?.replies.length ?? 0;

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [count]);

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      className="comment-thread"
      aria-label={thread ? "Comments" : "New comment"}
      style={style}
      // the editor has shortcuts for most keys
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          onClose();
        }
      }}
    >
      <header className="comment-thread__header">
        <h2>{thread ? "Comments" : "New comment"}</h2>
        {thread && (
          <button
            type="button"
            className={clsx("comment-thread__resolve", {
              "comment-thread__resolve--resolved": thread.root.isResolved,
            })}
            disabled={isBusy}
            onClick={() =>
              run(async () => {
                await comments.setResolved(
                  thread.root.id,
                  !thread.root.isResolved,
                );
                if (!thread.root.isResolved) {
                  onClose();
                }
              }, getErrorMessage)
            }
          >
            {checkIcon}
            {thread.root.isResolved ? "Reopen" : "Resolve"}
          </button>
        )}
        <button
          type="button"
          className="comment-thread__close"
          aria-label="Close"
          onClick={onClose}
        >
          {CloseIcon}
        </button>
      </header>
      <ErrorText>{error}</ErrorText>
      {thread && (
        <ul ref={listRef}>
          {[thread.root, ...thread.replies].map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              thread={thread}
              comments={comments}
              ownerId={ownerId}
              canModerate={canModerate}
            />
          ))}
        </ul>
      )}
      <CommentForm
        label={thread ? "Reply" : "Write a comment"}
        submitLabel={thread ? "Reply" : "Comment"}
        text={text}
        onTextChange={onTextChange}
        onSubmit={onAdd}
      />
    </section>
  );
};
