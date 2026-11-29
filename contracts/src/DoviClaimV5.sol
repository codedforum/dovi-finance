// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "openzeppelin-contracts/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "openzeppelin-contracts/contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "openzeppelin-contracts/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "openzeppelin-contracts/contracts/utils/cryptography/ECDSA.sol";

contract DoviClaimV5 is Ownable2Step, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    uint16 public constant MAX_FEE_BPS = 150;
    uint96 public constant MAX_MIN_FEE = 1_000_000;
    uint64 public constant MAX_EXPIRY = 30 days;
    uint16 public constant MAX_BATCH = 100;
    bytes32 public constant ATTEST_TYPEHASH = keccak256("Attest(bytes32 id,address recipient,uint64 deadline)");

    uint8 private constant OPEN = 1;
    uint8 private constant CLAIMED = 2;
    uint8 private constant RECLAIMED = 3;

    struct Claim {
        address sender;
        uint96 amount;
        uint96 fee;
        uint64 expiry;
        uint8 status;
        bytes32 recipientHash;
    }

    struct AutoPay {
        uint96 perPayment;
        uint96 perDay;
    }

    struct TokenCfg {
        bool enabled;
        uint96 minAmount;
        uint96 perClaimCap;
        uint96 globalCap;
        uint96 locked;
    }

    struct TokenClaim {
        address sender;
        address token;
        uint96 amount;
        uint64 expiry;
        uint8 status;
        bytes32 recipientHash;
    }

    IERC20 public immutable token;
    uint96 public immutable minAmount;

    address public attester;
    address public feeRecipient;
    uint16 public feeBps;
    uint96 public minFee;
    uint96 public perClaimCap;
    uint96 public perSenderDayCap;
    uint96 public globalCap;
    uint96 public totalLocked;
    bool public paused;

    mapping(bytes32 => Claim) public claims;
    mapping(address => mapping(uint64 => uint96)) public senderDaySpent;
    mapping(bytes32 => uint64) public reclaimAfter;
    mapping(address => bool) public executors;
    mapping(address => AutoPay) public autoPay;
    mapping(address => TokenCfg) public tokens;
    mapping(bytes32 => TokenClaim) public tokenClaims;

    event ClaimCreated(bytes32 indexed id, address indexed sender, bytes32 recipientHash, uint96 amount, uint96 fee, uint64 expiry);
    event ClaimLocked(bytes32 indexed id, uint64 reclaimAfter);
    event ClaimClaimed(bytes32 indexed id, address indexed recipient, uint96 amount, uint96 fee);
    event ClaimReclaimed(bytes32 indexed id, address indexed sender, uint96 returned);
    event Paused(bool value);
    event AttesterChanged(address attester);
    event FeeRecipientChanged(address feeRecipient);
    event FeeChanged(uint16 feeBps, uint96 minFee);
    event CapsChanged(uint96 perClaimCap, uint96 perSenderDayCap, uint96 globalCap);
    event ExecutorSet(address indexed executor, bool allowed);
    event AutoPaySet(address indexed payer, uint96 perPayment, uint96 perDay);
    event TokenConfigured(address indexed token, bool enabled, uint96 minAmount, uint96 perClaimCap, uint96 globalCap);
    event TokenClaimCreated(bytes32 indexed id, address indexed sender, address indexed token, bytes32 recipientHash, uint96 amount, uint64 expiry);
    event TokenClaimClaimed(bytes32 indexed id, address indexed recipient, address indexed token, uint96 amount);
    event TokenClaimReclaimed(bytes32 indexed id, address indexed sender, address indexed token, uint96 returned);

    error NotOpen();
    error Expired();
    error BadAmount();
    error BadExpiry();
    error BadRecipient();
    error BadSignature();
    error CapExceeded();
    error PausedError();
    error NotSender();
    error FeeTooHigh();
    error ZeroAddress();
    error Exists();
    error DeadlinePassed();
    error Locked();
    error BadLock();
    error BatchTooLarge();
    error LengthMismatch();
    error EmptyBatch();
    error NotExecutor();
    error AutoPayNotAllowed();
    error AutoPayLimit();
    error TokenNotEnabled();
    error BadToken();
    error TransferShort();

    constructor(
        address owner_,
        IERC20 token_,
        address attester_,
        address feeRecipient_,
        uint16 feeBps_,
        uint96 minFee_,
        uint96 minAmount_,
        uint96 perClaimCap_,
        uint96 perSenderDayCap_,
        uint96 globalCap_
    ) Ownable(owner_) EIP712("DoviClaim", "1") {
        if (attester_ == address(0) || feeRecipient_ == address(0) || address(token_) == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS || minFee_ > MAX_MIN_FEE) revert FeeTooHigh();
        if (perClaimCap_ < minAmount_) revert BadAmount();
        token = token_;
        minAmount = minAmount_;
        attester = attester_;
        feeRecipient = feeRecipient_;
        feeBps = feeBps_;
        minFee = minFee_;
        perClaimCap = perClaimCap_;
        perSenderDayCap = perSenderDayCap_;
        globalCap = globalCap_;
    }

    function implementationVersion() external pure returns (uint16) {
        return 5;
    }

    function quoteFee(uint96 amount) public view returns (uint96) {
        uint256 pct = (uint256(amount) * feeBps) / 10_000;
        return pct > minFee ? uint96(pct) : minFee;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /* creation */

    function createClaim(bytes32 id, bytes32 recipientHash, uint96 amount, uint64 expiry) external nonReentrant {
        if (paused) revert PausedError();
        uint96 total = _createOne(msg.sender, id, recipientHash, amount, expiry);
        token.safeTransferFrom(msg.sender, address(this), total);
    }

    function createBatch(bytes32[] calldata ids, bytes32[] calldata recipientHashes, uint96[] calldata amounts, uint64 expiry) external nonReentrant {
        if (paused) revert PausedError();
        _checkBatch(ids, recipientHashes, amounts);
        uint256 sum;
        for (uint256 i = 0; i < ids.length; i++) {
            sum += _createOne(msg.sender, ids[i], recipientHashes[i], amounts[i], expiry);
        }
        token.safeTransferFrom(msg.sender, address(this), sum);
    }

    function createClaimLocked(bytes32 id, bytes32 recipientHash, uint96 amount, uint64 expiry, uint64 lockUntil) external nonReentrant {
        if (paused) revert PausedError();
        _checkLock(lockUntil, expiry);
        uint96 total = _createOne(msg.sender, id, recipientHash, amount, expiry);
        reclaimAfter[id] = lockUntil;
        token.safeTransferFrom(msg.sender, address(this), total);
        emit ClaimLocked(id, lockUntil);
    }

    function createBatchLocked(bytes32[] calldata ids, bytes32[] calldata recipientHashes, uint96[] calldata amounts, uint64 expiry, uint64 lockUntil) external nonReentrant {
        if (paused) revert PausedError();
        _checkBatch(ids, recipientHashes, amounts);
        _checkLock(lockUntil, expiry);
        uint256 sum;
        for (uint256 i = 0; i < ids.length; i++) {
            sum += _createOne(msg.sender, ids[i], recipientHashes[i], amounts[i], expiry);
            reclaimAfter[ids[i]] = lockUntil;
            emit ClaimLocked(ids[i], lockUntil);
        }
        token.safeTransferFrom(msg.sender, address(this), sum);
    }

    function createClaimFor(address payer, bytes32 id, bytes32 recipientHash, uint96 amount, uint64 expiry) external nonReentrant {
        if (paused) revert PausedError();
        if (!executors[msg.sender]) revert NotExecutor();
        AutoPay memory cfg = autoPay[payer];
        if (cfg.perPayment == 0 || cfg.perDay == 0) revert AutoPayNotAllowed();
        if (amount > cfg.perPayment) revert AutoPayLimit();
        if (uint256(senderDaySpent[payer][uint64(block.timestamp / 1 days)]) + amount > cfg.perDay) revert AutoPayLimit();
        uint96 total = _createOne(payer, id, recipientHash, amount, expiry);
        token.safeTransferFrom(payer, address(this), total);
    }

    function _createOne(address payer, bytes32 id, bytes32 recipientHash, uint96 amount, uint64 expiry) internal returns (uint96 total) {
        if (claims[id].status != 0 || tokenClaims[id].status != 0) revert Exists();
        if (recipientHash == bytes32(0)) revert BadRecipient();
        if (amount < minAmount || amount > perClaimCap) revert BadAmount();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_EXPIRY) revert BadExpiry();

        uint64 day = uint64(block.timestamp / 1 days);
        uint96 spent = senderDaySpent[payer][day] + amount;
        if (spent > perSenderDayCap) revert CapExceeded();

        uint96 fee = quoteFee(amount);
        total = amount + fee;
        if (uint256(totalLocked) + total > globalCap) revert CapExceeded();

        senderDaySpent[payer][day] = spent;
        totalLocked += total;
        claims[id] = Claim({sender: payer, amount: amount, fee: fee, expiry: expiry, status: OPEN, recipientHash: recipientHash});
        reclaimAfter[id] = expiry;
        emit ClaimCreated(id, payer, recipientHash, amount, fee, expiry);
    }

    function _checkBatch(bytes32[] calldata ids, bytes32[] calldata recipientHashes, uint96[] calldata amounts) internal pure {
        uint256 n = ids.length;
        if (n == 0) revert EmptyBatch();
        if (n > MAX_BATCH) revert BatchTooLarge();
        if (recipientHashes.length != n || amounts.length != n) revert LengthMismatch();
    }

    function _checkLock(uint64 lockUntil, uint64 expiry) internal view {
        if (lockUntil <= block.timestamp || lockUntil > expiry) revert BadLock();
    }

    /* claim and reclaim */

    function claim(bytes32 id, address recipient, uint64 deadline, bytes calldata attestation) external nonReentrant {
        if (paused) revert PausedError();
        Claim storage c = claims[id];
        if (c.status != OPEN) revert NotOpen();
        if (block.timestamp > c.expiry) revert Expired();
        if (block.timestamp > deadline) revert DeadlinePassed();
        if (recipient == address(0)) revert BadRecipient();

        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(ATTEST_TYPEHASH, id, recipient, deadline)));
        if (ECDSA.recover(digest, attestation) != attester) revert BadSignature();

        uint96 amount = c.amount;
        uint96 fee = c.fee;
        c.status = CLAIMED;
        totalLocked -= amount + fee;

        token.safeTransfer(recipient, amount);
        if (fee > 0) token.safeTransfer(feeRecipient, fee);
        emit ClaimClaimed(id, recipient, amount, fee);
    }

    function reclaim(bytes32 id) external nonReentrant {
        Claim storage c = claims[id];
        if (c.status != OPEN) revert NotOpen();
        if (c.sender != msg.sender) revert NotSender();
        if (block.timestamp <= reclaimAfter[id]) revert Locked();
        uint96 back = c.amount + c.fee;
        c.status = RECLAIMED;
        totalLocked -= back;
        token.safeTransfer(msg.sender, back);
        emit ClaimReclaimed(id, msg.sender, back);
    }

    /* extra token escrow */

    function setToken(address t, bool enabled, uint96 minAmount_, uint96 perClaim, uint96 globalLocked) external onlyOwner {
        if (t == address(0) || t == address(token)) revert BadToken();
        if (perClaim < minAmount_) revert BadAmount();
        TokenCfg storage cfg = tokens[t];
        cfg.enabled = enabled;
        cfg.minAmount = minAmount_;
        cfg.perClaimCap = perClaim;
        cfg.globalCap = globalLocked;
        emit TokenConfigured(t, enabled, minAmount_, perClaim, globalLocked);
    }

    function createTokenClaim(address t, bytes32 id, bytes32 recipientHash, uint96 amount, uint64 expiry) external nonReentrant {
        if (paused) revert PausedError();
        TokenCfg storage cfg = tokens[t];
        if (!cfg.enabled) revert TokenNotEnabled();
        if (claims[id].status != 0 || tokenClaims[id].status != 0) revert Exists();
        if (recipientHash == bytes32(0)) revert BadRecipient();
        if (amount < cfg.minAmount || amount > cfg.perClaimCap) revert BadAmount();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_EXPIRY) revert BadExpiry();
        if (uint256(cfg.locked) + amount > cfg.globalCap) revert CapExceeded();

        cfg.locked += amount;
        tokenClaims[id] = TokenClaim({sender: msg.sender, token: t, amount: amount, expiry: expiry, status: OPEN, recipientHash: recipientHash});

        uint256 before = IERC20(t).balanceOf(address(this));
        IERC20(t).safeTransferFrom(msg.sender, address(this), amount);
        if (IERC20(t).balanceOf(address(this)) - before != amount) revert TransferShort();
        emit TokenClaimCreated(id, msg.sender, t, recipientHash, amount, expiry);
    }

    function claimToken(bytes32 id, address recipient, uint64 deadline, bytes calldata attestation) external nonReentrant {
        if (paused) revert PausedError();
        TokenClaim storage c = tokenClaims[id];
        if (c.status != OPEN) revert NotOpen();
        if (block.timestamp > c.expiry) revert Expired();
        if (block.timestamp > deadline) revert DeadlinePassed();
        if (recipient == address(0)) revert BadRecipient();

        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(ATTEST_TYPEHASH, id, recipient, deadline)));
        if (ECDSA.recover(digest, attestation) != attester) revert BadSignature();

        uint96 amount = c.amount;
        address t = c.token;
        c.status = CLAIMED;
        tokens[t].locked -= amount;
        IERC20(t).safeTransfer(recipient, amount);
        emit TokenClaimClaimed(id, recipient, t, amount);
    }

    function reclaimToken(bytes32 id) external nonReentrant {
        TokenClaim storage c = tokenClaims[id];
        if (c.status != OPEN) revert NotOpen();
        if (c.sender != msg.sender) revert NotSender();
        if (block.timestamp <= c.expiry) revert Locked();
        uint96 back = c.amount;
        address t = c.token;
        c.status = RECLAIMED;
        tokens[t].locked -= back;
        IERC20(t).safeTransfer(msg.sender, back);
        emit TokenClaimReclaimed(id, msg.sender, t, back);
    }

    /* admin */

    function setPaused(bool value) external onlyOwner {
        paused = value;
        emit Paused(value);
    }

    function setAttester(address value) external onlyOwner {
        if (value == address(0)) revert ZeroAddress();
        attester = value;
        emit AttesterChanged(value);
    }

    function setFeeRecipient(address value) external onlyOwner {
        if (value == address(0)) revert ZeroAddress();
        feeRecipient = value;
        emit FeeRecipientChanged(value);
    }

    function setFee(uint16 bps, uint96 minFee_) external onlyOwner {
        if (bps > MAX_FEE_BPS || minFee_ > MAX_MIN_FEE) revert FeeTooHigh();
        feeBps = bps;
        minFee = minFee_;
        emit FeeChanged(bps, minFee_);
    }

    function setCaps(uint96 perClaim, uint96 perSenderDay, uint96 globalLocked) external onlyOwner {
        if (perClaim < minAmount) revert BadAmount();
        perClaimCap = perClaim;
        perSenderDayCap = perSenderDay;
        globalCap = globalLocked;
        emit CapsChanged(perClaim, perSenderDay, globalLocked);
    }

    function setExecutor(address executor, bool allowed) external onlyOwner {
        if (executor == address(0)) revert ZeroAddress();
        executors[executor] = allowed;
        emit ExecutorSet(executor, allowed);
    }

    function setAutoPay(uint96 perPayment, uint96 perDay) external {
        autoPay[msg.sender] = AutoPay({perPayment: perPayment, perDay: perDay});
        emit AutoPaySet(msg.sender, perPayment, perDay);
    }
}
