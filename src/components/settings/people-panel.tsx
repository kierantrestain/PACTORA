"use client";

import { useEffect, useRef, useState } from "react";

import type { OrganizationRole } from "@/lib/organizations";
import type { PeopleList, Person, PersonRole } from "@/lib/people";

// Who has an account in this organisation, and their organisation-scoped roles
// (owner, admin, member). Administrators and owners only.
//
// The list that arrives stops at five hundred accounts, so finding a person
// is the server's job: what is typed is sent along, and the list on screen
// is the answer to it.

const GENERIC_ERROR_MESSAGE = "Something went wrong. Please try again.";
/** How long typing has to pause before the list is asked for again. */
const SEARCH_DELAY_MS = 250;
/** With fewer accounts than this, nobody needs to search. */
const SEARCH_FROM_TOTAL = 9;

type PeopleResponse =
  (Partial<PeopleList> & {
    actorRole?: OrganizationRole;
    error?: string;
    you?: string;
  }) | null;

function normalizeRole(role: PersonRole | string): OrganizationRole {
  if (role === "owner" || role === "admin" || role === "member") {
    return role;
  }

  return "member";
}

function roleLabel(role: OrganizationRole): string {
  if (role === "owner") {
    return "Owner";
  }

  if (role === "admin") {
    return "Administrator";
  }

  return "Member";
}

function readPeopleList(payload: PeopleResponse): PeopleList | null {
  if (!payload || !Array.isArray(payload.people)) {
    return null;
  }

  const normalizedPeople = payload.people.map((person) => ({
    ...person,
    role: normalizeRole(person.role),
  }));

  return {
    administratorCount:
      payload.administratorCount ??
      normalizedPeople.filter(
        (person) => person.role === "owner" || person.role === "admin",
      ).length,
    ownerCount:
      payload.ownerCount ??
      normalizedPeople.filter((person) => person.role === "owner").length,
    people: normalizedPeople,
    total: payload.total ?? normalizedPeople.length,
  };
}

export function PeoplePanel({
  isOrgOwner = false,
  part11Mode = false,
}: {
  isOrgOwner?: boolean;
  part11Mode?: boolean;
}) {
  function showsPart11(person: Person) {
    return (
      part11Mode ||
      person.hasOpenPart11Signing ||
      person.identityVerifiedAt !== null ||
      person.signingLockedAt !== null
    );
  }

  const [list, setList] = useState<PeopleList | null>(null);
  const [you, setYou] = useState<string | null>(null);
  const [actorRole, setActorRole] = useState<OrganizationRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  // What the list on screen was asked for: `filter`, once typing has paused.
  const [search, setSearch] = useState("");
  // Counts up to have the list asked for again with the same search.
  const [reloads, setReloads] = useState(0);
  // The search as it stands now, for an answer that arrives after it moved.
  const latestSearch = useRef(search);
  // Part 11: the person whose identity is being confirmed, and how.
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [verificationNote, setVerificationNote] = useState("");

  useEffect(() => {
    latestSearch.current = search;
  }, [search]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setSearch(filter.trim()),
      SEARCH_DELAY_MS,
    );

    return () => window.clearTimeout(timer);
  }, [filter]);

  useEffect(() => {
    const controller = new AbortController();

    fetch(`/api/admin/people?search=${encodeURIComponent(search)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = (await response
          .json()
          .catch(() => null)) as PeopleResponse;
        const loaded = readPeopleList(payload);

        if (!response.ok || !loaded) {
          setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
          return;
        }

        setList(loaded);
        setYou(payload?.you ?? null);
        setActorRole(payload?.actorRole ?? null);
        setError(null);
      })
      .catch((loadError: unknown) => {
        // Leaving the page, or typing on, cancels the request; that is not
        // a failure.
        if (!(
          loadError instanceof DOMException && loadError.name === "AbortError"
        )) {
          setError(GENERIC_ERROR_MESSAGE);
        }
      });

    return () => controller.abort();
  }, [search, reloads]);

  async function changeRole(person: Person, role: OrganizationRole) {
    if (pendingId || person.role === role) {
      return;
    }

    setPendingId(person.id);
    setError(null);

    try {
      const response = await fetch(
        `/api/admin/people/${encodeURIComponent(person.id)}`,
        {
          body: JSON.stringify({ role, search }),
          headers: { "content-type": "application/json" },
          method: "PATCH",
        },
      );
      const payload = (await response
        .json()
        .catch(() => null)) as PeopleResponse;
      const changed = readPeopleList(payload);

      if (!response.ok || !changed) {
        setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
        return;
      }

      // Having given up admin privileges, this page is no longer theirs to see.
      if (person.id === you && role === "member") {
        window.location.reload();
        return;
      }

      // The search moved on while this was being saved. The list that came
      // back answers the old one, so the list is asked for again.
      if (latestSearch.current !== search) {
        setReloads((count) => count + 1);
        return;
      }

      setList(changed);
    } catch {
      setError(GENERIC_ERROR_MESSAGE);
    } finally {
      setPendingId(null);
    }
  }

  async function resetTwoFactorFor(person: Person) {
    if (pendingId) {
      return;
    }

    setPendingId(person.id);
    setError(null);

    try {
      const response = await fetch(
        `/api/admin/people/${encodeURIComponent(person.id)}/two-factor?search=${encodeURIComponent(search)}`,
        { method: "DELETE" },
      );
      const payload = (await response
        .json()
        .catch(() => null)) as PeopleResponse;
      const changed = readPeopleList(payload);

      if (!response.ok || !changed) {
        setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
        return;
      }

      setResettingId(null);

      if (latestSearch.current !== search) {
        setReloads((count) => count + 1);
        return;
      }

      setList(changed);
    } catch {
      setError(GENERIC_ERROR_MESSAGE);
    } finally {
      setPendingId(null);
    }
  }

  async function changePart11(
    person: Person,
    action: "revoke" | "unlock" | "verify",
  ) {
    if (pendingId) {
      return;
    }

    setPendingId(person.id);
    setError(null);

    try {
      const response = await fetch(
        `/api/admin/people/${encodeURIComponent(person.id)}/part11`,
        {
          body: JSON.stringify({
            action,
            note: action === "verify" ? verificationNote : undefined,
            search,
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      const payload = (await response
        .json()
        .catch(() => null)) as PeopleResponse;
      const changed = readPeopleList(payload);

      if (!response.ok || !changed) {
        setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
        return;
      }

      setVerifyingId(null);
      setVerificationNote("");

      if (latestSearch.current !== search) {
        setReloads((count) => count + 1);
        return;
      }

      setList(changed);
    } catch {
      setError(GENERIC_ERROR_MESSAGE);
    } finally {
      setPendingId(null);
    }
  }

  const people = list?.people ?? null;
  const administratorCount = list?.administratorCount ?? 0;
  const ownerCount = list?.ownerCount ?? 0;
  const canManageOwners = actorRole ? actorRole === "owner" : isOrgOwner;
  const searching = filter.trim().length > 0 || search.length > 0;
  const canSearch =
    list !== null && (searching || list.total >= SEARCH_FROM_TOTAL);

  return (
    <section className="panel scroll-mt-28 space-y-5 p-5 sm:p-7" id="people">
      <div className="space-y-2">
        <h2 className="text-lg font-extrabold tracking-[-0.02em] text-(--fg)">
          People
        </h2>
        <p className="max-w-2xl text-sm leading-6 text-(--secondary)">
          Everyone who belongs to this organisation. Owners and administrators
          can manage workspace settings, answer signer data requests and receive
          the finished documents of accounts that are closed. Only owners can
          assign or change the owner role, and every organisation must keep at
          least one owner.
        </p>
      </div>

      {error ? (
        <div className="notice notice-danger" role="alert">
          {error}
        </div>
      ) : null}

      {people === null && !error ? (
        <p className="text-sm text-(--secondary)">Loading people...</p>
      ) : null}

      {canSearch ? (
        <label className="grid max-w-sm gap-1.5">
          <span className="text-[0.8125rem] font-semibold text-(--secondary)">
            Find a person
          </span>
          <input
            className="field-input"
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Name or email"
            type="search"
            value={filter}
          />
        </label>
      ) : null}

      {people ? (
        <ul aria-label="People" className="space-y-3">
          {people.map((person) => {
            const personRole = normalizeRole(person.role);
            const isOwner = personRole === "owner";
            const isAdmin = personRole === "admin";
            const isElevated = isOwner || isAdmin;
            const isYou = person.id === you;
            const isLastOwner = isOwner && ownerCount <= 1;
            const isLastAdmin = isElevated && administratorCount <= 1;
            const lockedByOwnerPermission = isOwner && !canManageOwners;
            const cannotPromote = !person.emailVerified || person.closing;
            const selectDisabled =
              pendingId !== null ||
              lockedByOwnerPermission ||
              isLastOwner ||
              (isLastAdmin && !canManageOwners) ||
              (!isElevated && cannotPromote);
            const selectTitle = lockedByOwnerPermission
              ? "Only an organisation owner can change an owner's role."
              : isLastOwner
                ? "There has to be at least one owner for this organisation."
                : isLastAdmin
                  ? "There has to be at least one administrator."
                  : !isElevated && !person.emailVerified
                    ? "Email must be confirmed before granting administrator access."
                    : !isElevated && person.closing
                      ? "Closing accounts cannot be granted administrator access."
                      : undefined;

            return (
              <li
                className="well flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                key={person.id}
              >
                <div className="min-w-0 space-y-1.5">
                  <p className="truncate text-[0.9375rem] font-bold text-(--fg)">
                    {person.name}
                  </p>
                  <p className="truncate text-sm text-(--secondary)">
                    {person.email}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <span
                      className={`pill ${isElevated ? "pill-accent" : "pill-neutral"}`}
                    >
                      {roleLabel(personRole)}
                    </span>
                    {isYou ? (
                      <span className="pill pill-neutral">You</span>
                    ) : null}
                    {!person.emailVerified ? (
                      <span className="pill pill-warning">
                        Email not confirmed
                      </span>
                    ) : null}
                    {person.closing ? (
                      <span className="pill pill-warning">Closing</span>
                    ) : null}
                    {showsPart11(person) ? (
                      person.identityVerifiedAt !== null ? (
                        <span
                          className="pill pill-success"
                          title={person.identityVerificationNote ?? undefined}
                        >
                          Identity confirmed
                        </span>
                      ) : (
                        <span className="pill pill-neutral">
                          Identity not confirmed
                        </span>
                      )
                    ) : null}
                    {person.signingLockedAt !== null ? (
                      <span className="pill pill-danger">Signing locked</span>
                    ) : null}
                    {person.twoFactorEnabled ? (
                      <span className="pill pill-success">Two-step on</span>
                    ) : null}
                  </div>
                  {person.twoFactorEnabled && !isYou ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {resettingId === person.id ? (
                        <>
                          <span className="text-sm text-(--secondary)">
                            Turn off their two-step sign-in and sign them out
                            everywhere?
                          </span>
                          <button
                            className="btn-quiet btn-quiet-danger"
                            disabled={pendingId !== null}
                            onClick={() => void resetTwoFactorFor(person)}
                            type="button"
                          >
                            {pendingId === person.id ? "Resetting..." : "Reset"}
                          </button>
                          <button
                            className="btn-quiet"
                            disabled={pendingId !== null}
                            onClick={() => setResettingId(null)}
                            type="button"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          aria-label={`Reset two-step sign-in for ${person.name}`}
                          className="btn-quiet"
                          disabled={pendingId !== null}
                          onClick={() => setResettingId(person.id)}
                          title="For someone who lost their phone and their backup codes."
                          type="button"
                        >
                          Reset two-step sign-in
                        </button>
                      )}
                    </div>
                  ) : null}
                  {/* Envelopes sent in Part 11 mode keep its rules after it is
                      turned off, so the controls stay for anyone they still
                      concern. */}
                  {showsPart11(person) ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {person.identityVerifiedAt === null ? (
                        part11Mode || person.hasOpenPart11Signing ? (
                          <button
                            aria-label={`Confirm ${person.name}'s identity`}
                            className="btn-quiet"
                            disabled={
                              pendingId !== null ||
                              !person.emailVerified ||
                              verifyingId === person.id
                            }
                            onClick={() => {
                              setVerifyingId(person.id);
                              setVerificationNote("");
                            }}
                            type="button"
                          >
                            Confirm identity
                          </button>
                        ) : null
                      ) : (
                        <button
                          aria-label={`Take back ${person.name}'s identity confirmation`}
                          className="btn-quiet btn-quiet-danger"
                          disabled={pendingId !== null}
                          onClick={() => void changePart11(person, "revoke")}
                          type="button"
                        >
                          Take back confirmation
                        </button>
                      )}
                      {person.signingLockedAt !== null ? (
                        <button
                          aria-label={`Unlock signing for ${person.name}`}
                          className="btn-quiet"
                          disabled={pendingId !== null}
                          onClick={() => void changePart11(person, "unlock")}
                          type="button"
                        >
                          Unlock signing
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {verifyingId === person.id ? (
                    <div className="grid max-w-md gap-2 pt-2">
                      <label className="grid gap-1.5">
                        <span className="text-[0.8125rem] font-semibold text-(--secondary)">
                          How did you check who this is?
                        </span>
                        <input
                          className="field-input"
                          maxLength={500}
                          onChange={(event) =>
                            setVerificationNote(event.target.value)
                          }
                          placeholder="For example: passport seen in person, HR record 4417"
                          value={verificationNote}
                        />
                      </label>
                      <div className="flex gap-2">
                        <button
                          className="btn-quiet"
                          disabled={
                            pendingId !== null ||
                            verificationNote.trim().length === 0
                          }
                          onClick={() => void changePart11(person, "verify")}
                          type="button"
                        >
                          {pendingId === person.id ? "Saving..." : "Save"}
                        </button>
                        <button
                          className="btn-quiet"
                          disabled={pendingId !== null}
                          onClick={() => setVerifyingId(null)}
                          type="button"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="shrink-0">
                  <label className="sr-only" htmlFor={`role-${person.id}`}>
                    Role for {person.name}
                  </label>
                  <select
                    aria-label={`Role for ${person.name}`}
                    className="field-input min-w-36"
                    disabled={selectDisabled}
                    id={`role-${person.id}`}
                    onChange={(event) =>
                      void changeRole(
                        person,
                        event.target.value as OrganizationRole,
                      )
                    }
                    title={selectTitle}
                    value={personRole}
                  >
                    <option
                      disabled={isLastAdmin || isLastOwner}
                      value="member"
                    >
                      Member
                    </option>
                    <option
                      disabled={
                        isLastOwner || (!isElevated && cannotPromote)
                      }
                      value="admin"
                    >
                      Administrator
                    </option>
                    {canManageOwners || isOwner ? (
                      <option
                        disabled={
                          !canManageOwners || (!isElevated && cannotPromote)
                        }
                        value="owner"
                      >
                        Owner
                      </option>
                    ) : null}
                  </select>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {people && people.length === 0 ? (
        <p className="text-sm text-(--secondary)">Nobody matches that.</p>
      ) : null}

      {list && list.total > list.people.length ? (
        <p className="text-sm text-(--secondary)">
          Showing the first {list.people.length} of {list.total}. Type part of a
          name or an email address above to find the others.
        </p>
      ) : null}
    </section>
  );
}
