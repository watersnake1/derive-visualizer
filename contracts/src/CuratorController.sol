// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IOnchainActionManager} from "./interfaces/IOnchainActionManager.sol";

/// @title CuratorController
/// @notice Owns the Derive vault subaccounts (TREND_PERPS, TREND_OPTIONS). A contract cannot sign
/// Derive actions, so it only ever acts through the L1 OnchainActionManager:
/// funding new subaccounts and setting session keys. The off-chain keeper trades
/// with a session key whose scopes this contract restricts to trading and vault
/// mint/burn: never withdraw, transfer, admin or key management.
///
/// Roles
///  - GOVERNOR_ROLE (TimelockController fed by the Safe): register subaccounts,
///    fund accounts, authorise keys, sweep L1 funds, unpause.
///  - GUARDIAN_ROLE (separate key, held by the watchdog): revoke keys and pause, instantly.
///  - OPERATOR_ROLE: renew the keeper key with exactly the scopes the governor approved.
///
/// No upgradeability: a new version is a new deployment that the old one hands off to.
contract CuratorController is AccessControl, Pausable {
    using SafeERC20 for IERC20;

    bytes32 public constant GOVERNOR_ROLE = keccak256("GOVERNOR_ROLE");
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");

    uint256 public constant SET_SESSION_KEY = 51;

    // Derive access scopes (derive-ts src/auth/scopes.ts)
    uint256 public constant SCOPE_ADMIN = 0;
    uint256 public constant SCOPE_WITHDRAW = 1;
    uint256 public constant SCOPE_TRADE_ORDERBOOK_PERP = 5;
    uint256 public constant SCOPE_TRADE_ORDERBOOK_OPTION = 6;
    uint256 public constant SCOPE_TRADE_RFQ_OPTION = 10;
    uint256 public constant SCOPE_TRANSFER_ALL = 11;
    uint256 public constant SCOPE_TRANSFER_DIFFERENT_OWNER = 14;
    uint256 public constant SCOPE_SET_SESSION_KEY = 15;
    uint256 public constant SCOPE_VAULT_CURATOR_MINT_AND_BURN = 19;
    uint256 public constant MAX_KNOWN_SCOPE = 22;

    /// @notice Longest a keeper key may live before it must be renewed.
    uint256 public constant MAX_KEEPER_LIFETIME = 7 days;
    /// @notice Longest a governor-approved one-off key (withdraw, vault create, cancel) may live.
    uint256 public constant MAX_TEMP_LIFETIME = 1 days;

    IOnchainActionManager public immutable actionManager;

    enum KeyKind {
        None,
        Keeper,
        Temporary
    }

    struct Grant {
        KeyKind kind;
        uint64 expiry;
        uint256[] scopes;
        uint256[] subaccountIds;
    }

    /// @notice Subaccounts this contract owns and lets keys act on.
    mapping(uint256 subaccountId => bool) public isRegistered;
    mapping(address key => Grant) internal _grants;

    event SubaccountRegistered(uint256 indexed subaccountId, bool registered);
    event AccountFunded(
        address indexed token, address indexed deriveAsset, uint256 amount, uint32 managerId, uint256 actionId
    );
    event KeyAuthorized(address indexed key, KeyKind kind, uint64 expiry, bytes32 grantHash, uint256 actionId);
    event KeyRevoked(address indexed key, address indexed by, uint256 actionId);
    event Swept(address indexed token, address indexed to, uint256 amount);

    error ZeroAddress();
    error EmptyScopes();
    error EmptySubaccounts();
    error ScopeNotAllowed(uint256 scope);
    error SubaccountNotRegistered(uint256 subaccountId);
    error BadExpiry(uint64 expiry, uint256 maxExpiry);
    error NotAKeeperKey(address key);

    constructor(IOnchainActionManager actionManager_, address governor, address guardian, address operator) {
        if (address(actionManager_) == address(0) || governor == address(0) || guardian == address(0)) {
            revert ZeroAddress();
        }
        actionManager = actionManager_;
        _grantRole(DEFAULT_ADMIN_ROLE, governor);
        _grantRole(GOVERNOR_ROLE, governor);
        _grantRole(GUARDIAN_ROLE, guardian);
        if (operator != address(0)) _grantRole(OPERATOR_ROLE, operator);
    }

    // ------------------------------------------------------------------ scopes

    /// @notice Scopes a keeper key may hold: orderbook perps (skew hedge), orderbook
    /// options, RFQ options, and vault share mint/burn (deposit/withdraw queue).
    function isKeeperScope(uint256 scope) public pure returns (bool) {
        return scope == SCOPE_TRADE_ORDERBOOK_PERP || scope == SCOPE_TRADE_ORDERBOOK_OPTION
            || scope == SCOPE_TRADE_RFQ_OPTION || scope == SCOPE_VAULT_CURATOR_MINT_AND_BURN;
    }

    /// @notice Scopes no key may ever hold, even a governor-approved temporary one:
    /// admin, key management, and transfers that could leave this owner.
    function isForbiddenScope(uint256 scope) public pure returns (bool) {
        return scope == SCOPE_ADMIN || scope == SCOPE_SET_SESSION_KEY || scope == SCOPE_TRANSFER_ALL
            || scope == SCOPE_TRANSFER_DIFFERENT_OWNER || scope > MAX_KNOWN_SCOPE;
    }

    // ------------------------------------------------------------- governance

    /// @notice Record a subaccount created by `fundNewAccount` once Derive credits it
    /// (the id comes from the Derive API; check its owner is this contract first).
    function setSubaccount(uint256 subaccountId, bool registered) external onlyRole(GOVERNOR_ROLE) {
        isRegistered[subaccountId] = registered;
        emit SubaccountRegistered(subaccountId, registered);
    }

    /// @notice Fund a new Derive subaccount owned by this contract (the curator stake).
    /// @param token the L1 ERC-20 this contract holds (e.g. USDC)
    /// @param deriveAsset Derive's asset address for it
    function fundNewAccount(IERC20 token, address deriveAsset, uint256 amount, uint32 managerId)
        external
        onlyRole(GOVERNOR_ROLE)
        returns (uint256 actionId)
    {
        token.forceApprove(address(actionManager), amount);
        actionId = actionManager.depositToNewSubaccount(deriveAsset, amount, managerId, address(this));
        token.forceApprove(address(actionManager), 0);
        emit AccountFunded(address(token), deriveAsset, amount, managerId, actionId);
    }

    /// @notice Authorise the keeper's session key. Only trading and vault mint/burn
    /// scopes, only on registered subaccounts, at most 7 days.
    function authorizeKeeper(address key, uint64 expiry, uint256[] calldata scopes, uint256[] calldata subaccountIds)
        external
        onlyRole(GOVERNOR_ROLE)
        whenNotPaused
        returns (uint256 actionId)
    {
        for (uint256 i; i < scopes.length; ++i) {
            if (!isKeeperScope(scopes[i])) revert ScopeNotAllowed(scopes[i]);
        }
        return _authorize(key, KeyKind.Keeper, expiry, MAX_KEEPER_LIFETIME, scopes, subaccountIds);
    }

    /// @notice Authorise a short-lived key for a one-off job the keeper must not be able
    /// to do: withdraw to this contract (Derive only lets an owner withdraw to itself),
    /// create the vault (VaultCuratorCreate), or cancel orders after an emergency.
    function authorizeTemporaryKey(
        address key,
        uint64 expiry,
        uint256[] calldata scopes,
        uint256[] calldata subaccountIds
    ) external onlyRole(GOVERNOR_ROLE) whenNotPaused returns (uint256 actionId) {
        for (uint256 i; i < scopes.length; ++i) {
            if (isForbiddenScope(scopes[i])) revert ScopeNotAllowed(scopes[i]);
        }
        return _authorize(key, KeyKind.Temporary, expiry, MAX_TEMP_LIFETIME, scopes, subaccountIds);
    }

    /// @notice Move L1 tokens (e.g. after a Derive withdrawal lands here) to `to`.
    function sweep(IERC20 token, address to, uint256 amount) external onlyRole(GOVERNOR_ROLE) {
        if (to == address(0)) revert ZeroAddress();
        token.safeTransfer(to, amount);
        emit Swept(address(token), to, amount);
    }

    function unpause() external onlyRole(GOVERNOR_ROLE) {
        _unpause();
    }

    // -------------------------------------------------------------- operator

    /// @notice Extend the keeper key with exactly the scopes and subaccounts the
    /// governor approved. Keeps the keeper live without a timelock vote every week.
    function renewKeeper(address key, uint64 expiry)
        external
        onlyRole(OPERATOR_ROLE)
        whenNotPaused
        returns (uint256 actionId)
    {
        Grant storage g = _grants[key];
        if (g.kind != KeyKind.Keeper) revert NotAKeeperKey(key);
        for (uint256 i; i < g.subaccountIds.length; ++i) {
            if (!isRegistered[g.subaccountIds[i]]) revert SubaccountNotRegistered(g.subaccountIds[i]);
        }
        _checkExpiry(expiry, MAX_KEEPER_LIFETIME);
        g.expiry = expiry;
        actionId = _setSessionKey(key, expiry, g.scopes, g.subaccountIds);
        emit KeyAuthorized(key, KeyKind.Keeper, expiry, _grantHash(key, g.scopes, g.subaccountIds), actionId);
    }

    // -------------------------------------------------------------- guardian

    /// @notice Revoke a key (expiry 0, across all subaccounts). Allowed while paused.
    function revokeKey(address key) public returns (uint256 actionId) {
        if (!hasRole(GUARDIAN_ROLE, msg.sender) && !hasRole(GOVERNOR_ROLE, msg.sender)) {
            revert AccessControlUnauthorizedAccount(msg.sender, GUARDIAN_ROLE);
        }
        delete _grants[key];
        actionId = _setSessionKey(key, 0, new uint256[](0), new uint256[](0));
        emit KeyRevoked(key, msg.sender, actionId);
    }

    /// @notice Revoke the key and stop all renewals and new keys until the governor unpauses.
    function emergencyRevoke(address key) external onlyRole(GUARDIAN_ROLE) returns (uint256 actionId) {
        actionId = revokeKey(key);
        if (!paused()) _pause();
    }

    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    // ----------------------------------------------------------------- views

    function grantOf(address key)
        external
        view
        returns (KeyKind kind, uint64 expiry, uint256[] memory scopes, uint256[] memory subaccountIds)
    {
        Grant storage g = _grants[key];
        return (g.kind, g.expiry, g.scopes, g.subaccountIds);
    }

    // -------------------------------------------------------------- internal

    function _authorize(
        address key,
        KeyKind kind,
        uint64 expiry,
        uint256 maxLifetime,
        uint256[] calldata scopes,
        uint256[] calldata subaccountIds
    ) internal returns (uint256 actionId) {
        if (key == address(0)) revert ZeroAddress();
        if (scopes.length == 0) revert EmptyScopes();
        // Derive reads an empty list as "every subaccount": never send one for a grant.
        if (subaccountIds.length == 0) revert EmptySubaccounts();
        for (uint256 i; i < subaccountIds.length; ++i) {
            if (!isRegistered[subaccountIds[i]]) revert SubaccountNotRegistered(subaccountIds[i]);
        }
        _checkExpiry(expiry, maxLifetime);

        Grant storage g = _grants[key];
        g.kind = kind;
        g.expiry = expiry;
        g.scopes = scopes;
        g.subaccountIds = subaccountIds;

        actionId = _setSessionKey(key, expiry, scopes, subaccountIds);
        emit KeyAuthorized(key, kind, expiry, _grantHash(key, scopes, subaccountIds), actionId);
    }

    function _checkExpiry(uint64 expiry, uint256 maxLifetime) internal view {
        uint256 maxExpiry = block.timestamp + maxLifetime;
        // forge-lint: disable-next-line(block-timestamp)
        if (expiry <= block.timestamp || expiry > maxExpiry) revert BadExpiry(expiry, maxExpiry);
    }

    function _setSessionKey(address key, uint256 expiry, uint256[] memory scopes, uint256[] memory subaccountIds)
        internal
        returns (uint256)
    {
        return actionManager.submit(SET_SESSION_KEY, abi.encode(key, expiry, scopes, subaccountIds));
    }

    function _grantHash(address key, uint256[] memory scopes, uint256[] memory subaccountIds)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(key, scopes, subaccountIds));
    }
}
